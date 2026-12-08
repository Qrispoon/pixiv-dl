import test from 'node:test';
import assert from 'node:assert/strict';
import { scanTag, PIXIV_EPOCH } from '../src/scan.mjs';

function makeMemoryState(initialCursor = null) {
  const cursors = new Map();
  if (initialCursor) cursors.set(initialCursor.key, initialCursor.value);
  return {
    getCursor: (k) => cursors.get(k) ?? null,
    setCursor: (k, v) => cursors.set(k, v),
    allCursors: () => cursors,
  };
}

function makeOpts(overrides = {}) {
  return {
    exact: false,
    sort: 'date',
    type: 'illust',
    r18: 'exclude',
    ai: 'exclude',
    since: null,
    until: '2026-12-07',
    maxPages: 200,
    searchParams: { search_target: 'partial_match_for_tags', sort: 'date_desc' },
    ...overrides,
  };
}

test('scanTag: 超过 360 天的区间会自动按 <=360 天分段向前滑动', async () => {
  const calls = [];
  const api = {
    async search(params) {
      calls.push({ start: params.start_date, end: params.end_date, offset: params.offset });
      return {
        illusts: [{ id: calls.length, create_date: `${params.end_date}T12:00:00+09:00` }],
        next_url: null,
      };
    },
  };

  const state = makeMemoryState();
  const seen = new Set();
  const results = [];
  for await (const w of scanTag(api, {
    word: '西行寺幽々子',
    opts: makeOpts({ since: '2024-01-01', until: '2026-12-07' }),
    state,
    seen,
  })) {
    results.push(w);
  }

  // 2024-01-01 ~ 2026-12-07 约 1071 天，应拆成 3 个 <=360 天窗口且覆盖到 2024-01-01
  assert.equal(calls.length, 3);
  assert.equal(calls[0].end, '2026-12-07');
  assert.equal(calls[0].start, '2025-12-12');
  assert.equal(calls[1].end, '2025-12-11');
  assert.equal(calls[1].start, '2024-12-16');
  assert.equal(calls[2].end, '2024-12-15');
  assert.equal(calls[2].start, '2024-01-01');
  assert.equal(results.length, 3);

  // 同游标重跑时应直接结束（不再发请求）
  const before = calls.length;
  for await (const _ of scanTag(api, {
    word: '西行寺幽々子',
    opts: makeOpts({ since: '2024-01-01', until: '2026-12-07' }),
    state,
    seen: new Set(),
  })) {
    assert.fail('已扫完的游标重跑不应再产出作品');
  }
  assert.equal(calls.length, before);
});

test('scanTag: 未传 since 时默认滑到 PIXIV_EPOCH 且每窗显式带 start_date', async () => {
  const calls = [];
  const api = {
    async search(params) {
      calls.push({ start: params.start_date, end: params.end_date });
      return { illusts: [], next_url: null };
    },
  };

  const state = makeMemoryState();
  for await (const _ of scanTag(api, {
    word: '西行寺幽々子',
    opts: makeOpts({ since: null, until: '2009-01-01' }),
    state,
    seen: new Set(),
  })) {
    // empty
  }

  assert.equal(calls.length, 2);
  assert.equal(calls[0].end, '2009-01-01');
  assert.ok(calls[0].start, '每个窗口都应显式传 start_date');
  assert.equal(calls.at(-1).start, PIXIV_EPOCH);
});

test('scanTag: --max-pages 命中时立刻中止而不丢失游标（即使未触发 offset 上限）', async () => {
  let reqs = 0;
  const api = {
    async search() {
      reqs++;
      return {
        illusts: [{ id: reqs, create_date: '2026-12-01T00:00:00+09:00' }],
        next_url: 'https://app-api.pixiv.net/next',
      };
    },
  };

  const state = makeMemoryState();
  const warnings = [];
  const items = [];
  for await (const w of scanTag(api, {
    word: '西行寺幽々子',
    opts: makeOpts({ since: '2024-01-01', until: '2026-12-07', maxPages: 2 }),
    state,
    log: { warn: (m) => warnings.push(m) },
    seen: new Set(),
  })) {
    items.push(w);
  }

  assert.equal(reqs, 2);
  assert.equal(items.length, 2);
  assert.equal(warnings.length, 1);
  const saved = [...state.allCursors().values()][0];
  assert.equal(saved.offset, 60);
  assert.equal(saved.end, '2026-12-07');
});
