import assert from 'node:assert/strict';
import test from 'node:test';

import { loadWechatArticle, normalizeWechatArticleUrl } from '@/modules/wechat-articles/wechat-articles.service.js';

const ARTICLE = 'https://mp.weixin.qq.com/s/Example-Test';

test('canonicalizes public article URLs and excludes other targets', () => {
  assert.equal(normalizeWechatArticleUrl(`${ARTICLE}?from=chat#anchor`)?.href, ARTICLE);
  assert.equal(
    normalizeWechatArticleUrl('https://mp.weixin.qq.com/s?idx=1&mid=20&sn=a123&__biz=abc&from=chat')?.href,
    'https://mp.weixin.qq.com/s?__biz=abc&mid=20&idx=1&sn=a123',
  );
  for (const url of [
    'http://mp.weixin.qq.com/s/example',
    'https://mp.weixin.qq.com.evil.test/s/example',
    'https://mp.weixin.qq.com@127.0.0.1/s/example',
    'https://user@mp.weixin.qq.com/s/example',
    'https://mp.weixin.qq.com:8443/s/example',
    'https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha',
    'https://mp.weixin.qq.com/s?idx=1&mid=20&sn=a123',
  ]) {
    assert.equal(normalizeWechatArticleUrl(url), undefined);
  }
});

test('extracts original article content and removes active or unrelated markup', async () => {
  const article = await loadWechatArticle(new URL(`${ARTICLE}?from=chat`), async (url) => {
    assert.equal(url.href, ARTICLE);
    return `<!doctype html>
      <h1 id="activity-name"> 研究 &amp; 实验 </h1><a id="js_name"> 作者 </a>
      <p>Outside article</p>
      <div id="js_content" style="visibility:hidden">
        <p onclick="bad()">第一段 <strong>原文</strong></p>
        <figure><img src="data:image/gif;base64,..." data-src="https://mmbiz.qpic.cn/example?x=2&amp;y=3"
          data-w="1080" data-ratio="0.5" alt="图 1" onerror="bad()"><figcaption>图注</figcaption></figure>
        <script>bad()</script><iframe src="https://evil.test/"></iframe>
        <form><input value="private"></form><svg><a href="/"></a></svg>
        <img src="https://mmbiz.qpic.cn.evil.test/example">
        <p><a href="javascript:bad()">危险链接文字</a> <a href="/s/original">原文链接</a></p>
      </div>`;
  });
  assert.equal(article.title, '研究 & 实验');
  assert.equal(article.author, '作者');
  assert.match(article.html, /<p>第一段 <strong>原文<\/strong><\/p>/);
  assert.match(article.html, /<img src="https:\/\/mmbiz\.qpic\.cn\/example\?x=2&amp;y=3" alt="图 1" width="1080" height="540"/);
  assert.match(article.html, /<figcaption>图注<\/figcaption>/);
  assert.match(article.html, /<a href="https:\/\/mp\.weixin\.qq\.com\/s\/original"/);
  assert.doesNotMatch(article.html, /bad\(\)|evil\.test|Outside article|private|data:image|visibility:hidden/);
});

test('treats a verification page as an unavailable preview', async () => {
  await assert.rejects(
    loadWechatArticle(new URL(ARTICLE), async () => '<h2>环境异常</h2>'),
    /did not return an article/,
  );
});
