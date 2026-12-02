---
id: NODE-001
layer: business-baseline
title: 资金订单与开票主体一致性基线
level: INVARIANT
status: DEPRECATED
tags:
  - billing
  - invoice
context_match:
  scope:
    - general
invariants:
  - 订单收款账户主体必须与开票主体一致
  - 已正式开票记录不可直接修改金额，须走红冲或退费流程
alternatives: []
citation:
  source: ""
  clause: ""
  effective_date: ""
relations:
  depends_on: []
  conflicts_with: []
summary: "## 规则说明
  涉及资金收款与票据开具的业务流程中，收款主体与开票主体需保持一致；若历史票据已开具，金额调整必须通过红冲或退费冲正流程处理，禁止直接覆盖原记录金额。"
---

## 规则说明

涉及资金收款与票据开具的业务流程中，收款主体与开票主体需保持一致；若历史票据已开具，金额调整必须通过红冲或退费冲正流程处理，禁止直接覆盖原记录金额。
