import assert from 'node:assert/strict';
import test from 'node:test';
import {mountLendingReview} from '../lqc-flow-production-readiness-005/lending-panel.mjs';

class Node extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.dataset = {};
    this.children = [];
    this.value = 'healthy';
  }
  get options() { return this.children; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

test('the product controls withhold values on expiration, replay and a single new input', () => {
  globalThis.document = {createElement: tag => new Node(tag)};
  globalThis.window = new EventTarget();
  try {
    let panel;
    mountLendingReview({after: node => { panel = node; }}, {
      getLocale: () => 'ko',
      date: value => String(value),
      amount: (amount, scale) => (Number(amount) / 10 ** scale).toFixed(scale)
    });
    const [, select, advance, reset, facts] = panel.children;
    const values = () => Object.fromEntries(facts.children.map(row => row.children.map(node => node.textContent)));
    advance.click();
    const expiry = values()['만료 시각 (합성 KST)'];
    assert.equal(values()['담보 평가액 (1.50 BNB)'], '900.01');
    assert.equal(select.disabled, true);
    for (const [index, status] of [...['관측 만료', '이전 관측 재전달', '한쪽만 새 관측'].entries()]) {
      advance.click();
      assert.match(values()['진단 갱신 상태'], new RegExp(status));
      assert.equal(values()['합성 세션 단계'], (index+2) + ' / 5');
      assert.equal(values()['담보 평가액 (1.50 BNB)'], undefined);
      assert.equal(values()['만료 시각 (합성 KST)'], expiry);
      assert.match(values()['금융 실행 상태'], /보류/);
    }
    assert.match(values()['평가 상태'], /두 번째 독립 관측 대기/);
    globalThis.window.dispatchEvent(new Event('lqc:localechange'));
    assert.equal(values()['합성 세션 단계'], '4 / 5');
    advance.click();
    assert.equal(values()['합성 세션 단계'], '5 / 5');
    assert.equal(values()['담보 평가액 (1.50 BNB)'], '915.01');
    assert.equal(values()['부채 평가액 (0.25 BNB)'], '157.51');
    assert.ok(Number(values()['만료 시각 (합성 KST)']) > Number(expiry));
    assert.match(values()['금융 실행 상태'], /보류/);
    assert.equal(advance.disabled, true);
    reset.click();
    assert.equal(values()['합성 세션 단계'], undefined);
    assert.equal(select.disabled, false);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
});
