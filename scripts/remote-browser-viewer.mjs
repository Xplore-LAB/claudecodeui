import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

// Build a single-file viewer without changing the installed noVNC source or its gateway.
export async function remoteBrowserViewer(directory, { direct = false } = {}) {
  const read = name => readFileSync(join(directory, name), 'utf8')
  const image = name => 'data:image/svg+xml;base64,' + readFileSync(join(directory, 'app/images', name)).toString('base64')
  const result = await build({
    stdin: { resolveDir: directory, contents: `
      import './app/error-handler.js';
      import UI from './app/ui.js';
      const start = () => UI.start({settings:{mandatory:{host:''}}});
      if (${direct ? "true" : "location.hash"}) start();
      else window.addEventListener('hashchange', start, {once:true});
    ` },
    bundle: true, format: 'iife', write: false, minify: true, target: 'chrome80',
    plugins: [{
      name: 'workspace-viewer',
      setup(builder) {
        // CSS rotation changes the bounding box, but RFB needs the unrotated dimensions.
        builder.onLoad({filter: /\/core\/rfb\.js$/}, () => ({
          contents: read('core/rfb.js').replace('return { w: r.width, h: r.height };',
            "return document.documentElement.classList.contains('desktop-sideways') ? {w:r.height, h:r.width} : {w:r.width,h:r.height};"),
        }))
        builder.onLoad({filter: /\/core\/util\/element\.js$/}, () => ({
          contents: read('core/util/element.js').replace('return pos;', `
            if (document.documentElement.classList.contains('desktop-sideways')) {
              return {x: pos.y, y: Math.max(0, bounds.width - 1 - pos.x)};
            }
            return pos;`),
        }))
        // The desktop supports Tight. Do not block startup on WebView hardware codec probes.
        builder.onLoad({filter: /\/core\/util\/browser\.js$/}, () => ({
          contents: read('core/util/browser.js').replace('await _checkWebCodecsH264DecodeSupport()', 'false'),
        }))
        builder.onLoad({filter: /\/app\/localization\.js$/}, () => ({
          contents: read('app/localization.js').replace('let response = await fetch(', `
            const embedded = ${JSON.stringify({zh_CN: JSON.parse(read('app/locale/zh_CN.json')), zh_TW: JSON.parse(read('app/locale/zh_TW.json'))})};
            if (embedded[this.language]) { this._dictionary = embedded[this.language]; return; }
            let response = await fetch(`),
        }))
        builder.onLoad({filter: /\/app\/ui\.js$/}, () => ({
          contents: read('app/ui.js')
            .replaceAll(', location.href)', ', document.baseURI)')
            .replace("await fetch('./package.json')", `Response.json({version:${JSON.stringify(JSON.parse(read('package.json')).version)}})`),
        }))
      },
    }],
  })
  const css = ['constants', 'base', 'input'].map(name => read('app/styles/' + name + '.css')).join('\n')
    .replace(/\.\.\/images\/([\w.-]+\.svg)/g, (_, name) => image(name))
    .replace('Orbitron700.woff', 'data:font/woff;base64,' + readFileSync(join(directory, 'app/styles/Orbitron700.woff')).toString('base64'))
    .replace('Orbitron700.ttf', 'app/styles/Orbitron700.ttf')
  const html = read(existsSync(join(directory, 'vnc.source.html')) ? 'vnc.source.html' : 'vnc.html')
    .replace(/<link\b[^>]*>/g, '')
    .replace(/<script\b[\s\S]*?<\/script>/g, '')
    .replace(/src="app\/images\/([\w.-]+\.svg)"/g, (_, name) => 'src="' + image(name) + '"')
    .replace('<audio id="noVNC_bell">', '<audio id="noVNC_bell" preload="none">')
    .replace('</body>', () => `
      <button type="button" id="desktop-rotate" aria-pressed="false">↻ 横屏</button>
      <script>
        (function(){
          var btn=document.getElementById('desktop-rotate');
          var portrait=matchMedia('(orientation: portrait)');
          function rotate(on){
            document.documentElement.classList.toggle('desktop-sideways',on);
            btn.textContent=on?'↺ 竖屏':'↻ 横屏';
            btn.setAttribute('aria-pressed',String(on));
          }
          btn.onclick=function(){rotate(btn.getAttribute('aria-pressed')!=='true')};
          portrait.addListener(function(){rotate(false)});
        })();
      </script></body>`)
    .replace('<body>', () => `<body>
      <div id="desktop-stage" style="position:fixed;top:8px;left:8px;z-index:2147483647;color:white;background:#22354b;padding:8px;font:14px sans-serif">正在启动桌面 · ${direct ? 'SSH' : '网页'} 02</div>
      <script>
        (function(){
          var label=document.getElementById('desktop-stage'),root=document.documentElement;
          var observer=new MutationObserver(update);
          function update(){
            if(root.classList.contains('noVNC_connected') || !root.classList.contains('noVNC_loading') && !root.classList.contains('noVNC_connecting')){
              observer.disconnect(); label.remove(); return;
            }
            if(root.classList.contains('noVNC_connecting')) label.textContent='正在连接桌面 · ${direct ? 'SSH' : '网页'} 03';
          }
          observer.observe(root,{attributes:true,attributeFilter:['class']});
          setTimeout(function(){
            if(!label.isConnected) return;
            label.textContent += ' · 等待超时';
            var btn=document.createElement('button');btn.textContent='重试';
            btn.onclick=function(){
              if(window.parent!==window) window.parent.postMessage('cloudcli:remote-browser-reconnect',location.origin);
              else location.reload();
            };
            label.appendChild(btn);
          },12000);
        })();
      </script>`)
    .replace('</body>', () => `<script>${result.outputFiles[0].text}</script></body>`)
    .replace('</head>', () => `<link rel="icon" href="data:,"><base href="${direct ? "./" : "../remote-browser/"}"><meta name="referrer" content="no-referrer">
      <style>${css}
        html,body{overflow:hidden}
        #desktop-rotate{display:none;position:fixed;left:12px;bottom:12px;z-index:5;min-height:44px;
          padding:0 14px;border:1px solid white;border-radius:8px;background:#26334a;color:white;font:inherit;touch-action:manipulation}
        @media(orientation:portrait){.noVNC_connected #desktop-rotate{display:block}}
        .desktop-sideways #noVNC_container{position:absolute;left:100%;top:0;width:100vh;width:100dvh;height:100vw;
          transform-origin:0 0;transform:rotate(90deg)}
        .desktop-sideways #desktop-rotate,.desktop-sideways #noVNC_device_keyboard{opacity:.8;min-height:36px;bottom:4px}
      </style></head>`)
  if (direct) return html
  const hash = createHash('sha256').update(html).digest('hex').slice(0, 16)
  const fileName = 'assets/desktop-' + hash + '.html'
  return {
    name: 'remote-browser-viewer',
    config: () => ({ define: { 'import.meta.env.VITE_DESKTOP_VIEWER': JSON.stringify(fileName) } }),
    generateBundle() { this.emitFile({ type: 'asset', fileName, source: html }) },
  }
}
