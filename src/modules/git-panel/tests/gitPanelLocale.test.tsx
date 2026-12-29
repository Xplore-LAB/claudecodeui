import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { test } from 'vitest';

import GitPanel from '@/modules/git-panel/GitPanel';
import { i18n } from '@/modules/i18n';

test('opening Git loads its translations without a prior visit to another view', async () => {
  await i18n.changeLanguage('zh-CN');

  render(<Suspense fallback={null}><GitPanel selectedProject={null} /></Suspense>);

  assert.ok(await screen.findByText('选择项目以查看版本控制'));
  assert.equal(i18n.t('git:tabs.changes'), '更改');
  assert.equal(i18n.t('git:tabs.history'), '提交记录');
});
