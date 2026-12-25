"""Serve local speech synthesis to Linger, with PCM streaming for voice sessions."""

import argparse
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import logging
from pathlib import Path
import re
import subprocess

import numpy as np


def load_kokoro(root):
    import sherpa_onnx

    kokoro = sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=str(root / 'model.int8.onnx'),
        voices=str(root / 'voices.bin'),
        tokens=str(root / 'tokens.txt'),
        data_dir=str(root / 'espeak-ng-data'),
        lexicon=','.join(str(root / name) for name in ('lexicon-us-en.txt', 'lexicon-zh.txt')),
    )
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(kokoro=kokoro, num_threads=4, provider='cpu'),
        rule_fsts=','.join(str(root / name) for name in ('date-zh.fst', 'number-zh.fst', 'phone-zh.fst')),
    )
    tts = sherpa_onnx.OfflineTts(config)

    def generate(text):
        sentences = re.split(r'(?<=[。！？!?])\s*|(?<=[.])\s+', text)
        speaker = 13 if re.search(r'[\u3400-\u9fff]', text) else 0
        silence = np.zeros(tts.sample_rate // 8, dtype=np.float32)
        started = False
        for sentence in sentences:
            for part in re.findall(r'.{1,100}(?:\s+|$)|.{1,100}', sentence):
                if not re.search(r'\w', part):
                    continue
                audio = tts.generate(part.strip(), sid=speaker, speed=0.92)
                if len(audio.samples):
                    if started:
                        yield silence
                    yield np.asarray(audio.samples, dtype=np.float32)
                    started = True

    return tts.sample_rate, generate


def load_chattts(root, device):
    import ChatTTS
    import torch

    sample_rate = 24000
    torch.set_default_dtype(torch.float32)
    torch.set_num_threads(4)
    logger = logging.getLogger('linger-chattts')
    logger.setLevel(logging.ERROR)
    chat = ChatTTS.Chat(logger=logger)
    if not chat.load(source='custom', custom_path=str(root), device=torch.device(device), compile=False):
        raise RuntimeError('Could not load local ChatTTS weights')
    # A fixed synthetic speaker keeps the voice consistent across replies and restarts.
    torch.manual_seed(317)
    speaker = chat.sample_random_speaker()

    def generate(text):
        params = ChatTTS.Chat.InferCodeParams(
            spk_emb=speaker, prompt='[speed_5]', manual_seed=37,
            temperature=0.32, top_P=0.7, top_K=20, max_new_token=1200,
            show_tqdm=False, stream_batch=12, stream_speed=5760, pass_first_n_batches=1,
        )
        chunks = chat.infer(text, stream=True, split_text=False, skip_refine_text=True,
                            params_infer_code=params)
        try:
            for output in chunks:
                if output is None or len(output) == 0 or output[0] is None:
                    continue
                chunk = np.asarray(output[0], dtype=np.float32).reshape(-1)
                if chunk.size and np.isfinite(chunk).all():
                    yield chunk
        finally:
            chat.interrupt()
            chunks.close()

    # Warm the first inference before serving requests.
    for _ in generate('你好，欢迎回来。'):
        pass
    return sample_rate, generate


def pcm16(samples):
    return (np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes()


def normalize(samples, sample_rate):
    peak_positions = np.flatnonzero(np.abs(samples) > 0.008)
    if not peak_positions.size:
        raise ValueError('Model produced silent audio')
    pad = sample_rate // 20
    samples = samples[max(0, peak_positions[0] - pad):peak_positions[-1] + pad + 1]
    gain = min(0.14 / (np.sqrt(np.mean(samples ** 2)) + 1e-8),
               0.94 / np.max(np.abs(samples)))
    return samples * gain


def create_handler(sample_rate, generate, engine):
    @lru_cache(maxsize=12)
    def synthesize(text):
        chunks = list(generate(text))
        if not chunks:
            raise ValueError('Model produced no audio')
        audio = np.concatenate(chunks)
        if engine == 'chattts':
            audio = normalize(audio, sample_rate)
        return subprocess.run(
            ['ffmpeg', '-v', 'error', '-f', 's16le', '-ar', str(sample_rate), '-ac', '1',
             '-i', 'pipe:0', '-codec:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3', 'pipe:1'],
            input=pcm16(audio), capture_output=True, check=True, timeout=15,
        ).stdout

    class SpeechHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200 if self.path == '/healthz' else 404)
            self.send_header('X-Linger-Speech-Engine', engine)
            self.end_headers()

        def do_POST(self):
            if self.path not in {'/synthesize', '/stream'}:
                return self.send_error(404)
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 16384:
                    return self.send_error(400)
                text = json.loads(self.rfile.read(length))['text']
                if not isinstance(text, str) or not 0 < len(text.strip()) <= 240:
                    return self.send_error(400)
            except (ValueError, KeyError, TypeError):
                return self.send_error(400)
            if self.path == '/stream':
                return self.stream(text.strip())
            try:
                audio = synthesize(text.strip())
            except (ValueError, RuntimeError, subprocess.SubprocessError):
                return self.send_error(503)
            self.send_response(200)
            self.send_header('Content-Type', 'audio/mpeg')
            self.send_header('Content-Length', str(len(audio)))
            self.send_header('X-Linger-Speech-Engine', engine)
            self.end_headers()
            try:
                self.wfile.write(audio)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def stream(self, text):
            # A disconnected client closes the generator before the next voice turn.
            chunks = generate(text)
            try:
                first = next(chunks)
            except (StopIteration, ValueError, RuntimeError):
                chunks.close()
                return self.send_error(503)
            try:
                self.send_response(200)
                self.send_header('Content-Type', 'audio/pcm')
                self.send_header('X-Sample-Rate', str(sample_rate))
                self.send_header('X-PCM-Format', 's16le')
                self.send_header('X-PCM-Channels', '1')
                self.send_header('X-Linger-Speech-Engine', engine)
                self.end_headers()
                self.wfile.write(pcm16(first))
                for chunk in chunks:
                    self.wfile.write(pcm16(chunk))
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                chunks.close()

        def log_message(self, *_args):
            pass

    return SpeechHandler


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model_directory', type=Path)
    parser.add_argument('--port', type=int, default=18092)
    parser.add_argument('--engine', choices=('kokoro', 'chattts'), default='kokoro')
    parser.add_argument('--device', choices=('cuda', 'cpu'), default='cpu')
    args = parser.parse_args()
    if args.engine == 'chattts':
        sample_rate, generate = load_chattts(args.model_directory, args.device)
    else:
        sample_rate, generate = load_kokoro(args.model_directory)
    handler = create_handler(sample_rate, generate, args.engine)
    HTTPServer(('127.0.0.1', args.port), handler).serve_forever()
