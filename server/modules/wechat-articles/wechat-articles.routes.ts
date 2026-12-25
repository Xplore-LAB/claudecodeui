import { Router } from 'express';

import { loadWechatArticle, normalizeWechatArticleUrl } from '@/modules/wechat-articles/wechat-articles.service.js';

const router = Router();

router.get('/', async (req, res) => {
  const url = normalizeWechatArticleUrl(req.query.url);
  if (!url) {
    res.status(400).json({ error: 'A public WeChat article URL is required.' });
    return;
  }

  try {
    const article = await loadWechatArticle(url);
    res.json(article);
  } catch {
    res.status(502).json({ error: 'The WeChat article could not be read.' });
  }
});

export default router;
