const $ = (selector, root = document) => root.querySelector(selector);
const view = $('#view');
const drawer = $('#drawer');
const states = { DRAFT: '待审核', ACTIVE: '已发布', DEPRECATED: '已停用' };
const pages = {
  nodes: ['规则库', '查找、编辑和审核各逻辑层的业务规则。'],
  miner: ['文档提取', '从政策和业务文档生成待审核的规则草稿。'],
  query: ['检索与校验', '试查业务规则，检查索引。'],
  config: ['工作区设置', '管理逻辑层和模型连接。'],
  exchange: ['导入与导出', '交换结构化规则或整组规则。'],
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const pretty = value => JSON.stringify(value, null, 2);
const separated = value => String(value ?? '').split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
const values = form => Object.fromEntries(new FormData(form));
const option = (value, label) => `<option value="${esc(value)}">${esc(label)}</option>`;
const layerOptions = layers => layers.map(layer => option(layer.id, layer.name)).join('');
const field = (label, control, wide = false) => `<label class="field${wide ? ' wide' : ''}">${label}${control}</label>`;
const input = (name, value = '', attributes = '') => `<input name="${name}" value="${esc(value)}" ${attributes}>`;
const area = (name, value = '', rows = 3) => `<textarea name="${name}" rows="${rows}">${esc(value)}</textarea>`;
const checkbox = (name, label, checked) => `<label class="check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}>${label}</label>`;
const badge = status => `<span class="pill ${esc(status.toLowerCase())}">${esc(states[status])}</span>`;
const tags = list => `<span class="tags">${list.map(tag => `<span class="pill tag">${esc(tag)}</span>`).join('')}</span>`;

async function api(path, method = 'GET', data) {
  const options = { method };
  if (data instanceof FormData || data instanceof Blob) options.body = data;
  else if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api' + path, options);
  const result = await response.json();
  if (!response.ok) {
    const issues = result.lint?.errors ?? result.index?.lint?.errors ?? [];
    let message = result.error || '请求失败，请重试。';
    try {
      const details = JSON.parse(message);
      if (Array.isArray(details)) message = details.map(issue => `${issue.path.join('.')} ${issue.message}`).join('；');
    } catch { /* Most errors already contain a plain-text message. */ }
    throw Error([message, ...issues.map(issue => issue.message)].join(' · '));
  }
  return result;
}

function feedback(target, message = '', error = false) {
  target.hidden = !message;
  target.className = 'feedback' + (error ? ' error' : '');
  target.textContent = message;
}

async function run(control, target, task, busyLabel = '处理中…') {
  const form = control.form;
  const buttons = form ? [...form.querySelectorAll('button:not(:disabled)')] : [control];
  if (control.disabled) return;
  const label = control.textContent;
  buttons.forEach(button => { button.disabled = true; });
  control.textContent = busyLabel;
  feedback(target);
  try { await task(); }
  catch (error) { feedback(target, error.message, true); }
  finally {
    control.textContent = label;
    buttons.forEach(button => { button.disabled = false; });
  }
}

const ruleFilters = { q: '', layer: '', tag: '', status: '' };
const rulePath = id => '/nodes/' + encodeURIComponent(id);

async function rules(page, actions) {
  const [config, initial] = await Promise.all([api('/config/layers'), api('/nodes')]);
  if (!page.isConnected) return;
  $('#workspace').textContent = config.project;
  let nodes = initial;
  const { layers } = config;
  const names = new Map(layers.map(layer => [layer.id, layer.name]));
  actions.innerHTML = '<a class="button" href="#miner">↑ 导入文档</a><button class="primary" id="new-rule">＋ 新建规则</button>';
  page.innerHTML = `<div class="stats" aria-label="按状态筛选"></div>
    <section class="panel list-panel" aria-label="规则列表">
      <div class="filters">
        ${field('搜索规则', input('q', ruleFilters.q, 'type="search" placeholder="标题、编号或正文"'))}
        ${field('逻辑层', `<select name="layer">${option('', '全部逻辑层')}${layerOptions(layers)}</select>`)}
        ${field('业务标签', '<select name="tag"></select>')}
      </div>
      <div class="rule-header" aria-hidden="true"><span>规则</span><span>逻辑层</span><span>状态</span><span>标签</span></div>
      <div class="rule-list"></div>
      <p class="list-footer muted" aria-live="polite"></p>
    </section>`;
  const stats = $('.stats', page);
  const list = $('.rule-list', page);
  const tagSelect = $('[name=tag]', page);
  const layerSelect = $('[name=layer]', page);
  layerSelect.value = ruleFilters.layer;
  ruleFilters.layer = layerSelect.value;

  function updateTags() {
    const all = [...new Set(nodes.flatMap(node => node.tags))].sort();
    tagSelect.innerHTML = option('', '全部标签') + all.map(tag => option(tag, tag)).join('');
    tagSelect.value = ruleFilters.tag;
    ruleFilters.tag = tagSelect.value;
  }

  function refresh() {
    const { q, layer, tag, status } = ruleFilters;
    const keyword = q.trim().toLowerCase();
    stats.innerHTML = [['', '全部规则'], ...Object.entries(states)].map(([key, label]) => {
      const count = nodes.filter(node => !key || node.status === key).length;
      return `<button class="stat" data-status="${key}" aria-pressed="${status === key}"><span>${label}</span><strong>${count}</strong></button>`;
    }).join('');
    const filtered = nodes.filter(node => {
      const searchable = [node.id, node.title, node.body, ...node.tags].join(' ').toLowerCase();
      return (!status || node.status === status) && (!layer || node.layer === layer) &&
        (!tag || node.tags.includes(tag)) && searchable.includes(keyword);
    });
    list.innerHTML = filtered.map(node => `<button class="rule-row" data-rule="${esc(node.id)}">
      <span class="rule-name"><strong>${esc(node.title)}</strong><small>${esc(node.id)}</small></span>
      <span class="rule-layer">${esc(names.get(node.layer) ?? node.layer)}</span>
      ${badge(node.status)}${tags(node.tags)}
    </button>`).join('') || `<div class="empty"><p>${nodes.length ? '当前筛选条件下没有规则。' : '规则库还没有内容。'}</p>
      ${nodes.length ? '<button class="quiet" data-clear>清除筛选</button>' : ''}</div>`;
    $('.list-footer', page).textContent = `显示 ${filtered.length} 条 · 共 ${nodes.length} 条`;
  }

  async function reload() {
    nodes = await api('/nodes');
    updateTags();
    refresh();
  }

  page.addEventListener('input', event => {
    const { name, value } = event.target;
    if (!['q', 'layer', 'tag'].includes(name)) return;
    ruleFilters[name] = value;
    refresh();
  });
  page.onclick = event => {
    const status = event.target.closest('[data-status]');
    const rule = event.target.closest('[data-rule]');
    if (status) {
      ruleFilters.status = status.dataset.status;
      refresh();
      [...stats.children].find(button => button.dataset.status === ruleFilters.status)?.focus();
    }
    if (rule) editRule(layers, nodes, nodes.find(node => node.id === rule.dataset.rule), reload);
    if (event.target.closest('[data-clear]')) {
      Object.assign(ruleFilters, { q: '', layer: '', tag: '', status: '' });
      tagSelect.value = layerSelect.value = $('[name=q]', page).value = '';
      refresh();
      $('[name=q]', page).focus();
    }
  };
  $('#new-rule', actions).onclick = () => editRule(layers, nodes, null, async () => {
    Object.assign(ruleFilters, { q: '', layer: '', tag: '', status: 'DRAFT' });
    layerSelect.value = $('[name=q]', page).value = '';
    await reload();
  });
  updateTags();
  refresh();
}

function editRule(layers, rules, node, onSaved) {
  const draft = node ?? {
    id: '', title: '', status: 'DRAFT', level: 'INVARIANT', tags: [], body: '',
    citation: {}, relations: { depends_on: [], conflicts_with: [] },
    layer: layers.find(layer => layer.mode === 'BASELINE')?.id ?? layers[0].id,
  };
  const { citation } = draft;
  const relations = {
    depends_on: [...new Set(draft.relations.depends_on)],
    conflicts_with: [...new Set(draft.relations.conflicts_with)],
  };
  const relationTypes = [['depends_on', '依赖规则'], ['conflicts_with', '冲突规则']];
  const ruleNames = new Map(rules.map(rule => [rule.id, rule.title]));
  drawer.innerHTML = `<form class="drawer-form">
    <header class="drawer-head"><div><h2 id="drawer-title">${node ? '编辑规则' : '新建规则'}</h2><p class="muted">${node ? esc(node.id) + ' · ' + states[node.status] : '新规则将保存为待审核草稿'}</p></div>
      <button type="button" class="quiet" data-close aria-label="关闭编辑面板">✕</button>
    </header>
    <div class="drawer-body stack">
      <div class="feedback" data-feedback role="status" hidden></div>
      <div class="fields">
        ${field('规则标题', input('title', draft.title, 'required'), true)}
        ${field('规则编号', input('id', draft.id, node ? 'readonly' : 'required pattern="[A-Za-z0-9_\\-]+" placeholder="例如 RULE-001"'))}
        ${field('逻辑层', `<select name="layer">${layerOptions(layers)}</select>`)}
        ${field('业务标签', input('tags', draft.tags.join(', '), 'placeholder="用逗号分隔"'), true)}
        ${field('规则正文（Markdown）', area('body', draft.body, 7), true)}
        <p class="help wide">在正文中写清适用场景和业务约束。</p>
        ${field('规则级别', input('level', draft.level, 'required'))}
      </div>
      <details data-citations><summary>引用依据</summary><div class="fields">
        ${field('来源', input('source', citation.source))}
        ${field('条款', input('clause', citation.clause))}
        ${field('生效日期', input('effective_date', citation.effective_date, 'placeholder="YYYY-MM-DD"'))}
        ${field('原文摘录', area('quote', citation.quote), true)}
      </div></details>
      <div class="rule-relations stack">${relationTypes.map(([type, label]) => `<details id="${type}">
        <summary>${label} <span class="pill tag" data-count></span></summary>
        <div class="stack" data-relation-content></div>
      </details>`).join('')}</div>
    </div>
    <footer class="drawer-foot">
      <div class="actions">${node ? `<button type="button" class="danger quiet" data-delete>删除</button>
        ${draft.status !== 'DEPRECATED' ? '<button type="button" class="quiet" data-deprecate>停用</button>' : ''}
        <a class="button" download href="/api/rules/export/${encodeURIComponent(node.id)}">导出 Markdown</a>` : ''}</div>
      <div class="actions"><button type="button" data-close>取消</button>
        <button type="submit" ${node ? '' : 'class="primary"'}>保存草稿</button>
        ${node ? '<button type="submit" class="primary" data-publish>保存并发布</button>' : ''}
      </div>
    </footer>
  </form>`;
  const form = $('form', drawer);
  form.elements.layer.value = draft.layer;
  const local = $('[data-feedback]', form);
  const edits = () => pretty({ fields: values(form), relations });
  const original = edits();
  for (const [type, label] of relationTypes) {
    const section = $('#' + type, form);
    function render() {
      const ids = relations[type];
      const available = rules.filter(rule => rule.id !== draft.id && !ids.includes(rule.id));
      $('[data-count]', section).textContent = ids.length + ' 条';
      const content = $('[data-relation-content]', section);
      content.innerHTML = `
        ${ids.length ? `<ul>${ids.map(id => `<li>
          <code>${esc(id)}</code><span>${esc(ruleNames.get(id) ?? '规则不存在')}</span>
          <button type="button" class="quiet" data-remove="${esc(id)}" aria-label="移除规则 ${esc(id)}">移除</button>
        </li>`).join('')}</ul>` : '<p class="help">暂无关联规则</p>'}
        ${available.length ? `<div class="actions">
          <select aria-label="选择${label}">${option('', '选择规则')}
            ${available.map(rule => option(rule.id, rule.id + ' · ' + rule.title)).join('')}
          </select>
          <button type="button" data-add>添加</button>
        </div>` : ''}`;
      content.onclick = event => {
        const remove = event.target.closest('[data-remove]');
        if (remove) {
          relations[type] = ids.filter(id => id !== remove.dataset.remove);
          render();
        }
        if (event.target.closest('[data-add]')) {
          const id = $('select', content).value;
          if (id) { ids.push(id); render(); }
        }
      };
    }
    render();
  }
  const focusBack = document.activeElement;
  function dismiss() {
    if (edits() === original || confirm('放弃本次尚未保存的修改？')) drawer.close();
  }
  function updateCitation() {
    const required = layers.find(layer => layer.id === form.elements.layer.value)?.require_citation;
    form.elements.source.required = form.elements.clause.required = Boolean(required);
    const section = $('[data-citations]', form);
    $('summary', section).textContent = required ? '引用依据（来源和条款必填）' : '引用依据';
    if (required) section.open = true;
  }
  updateCitation();
  form.elements.layer.onchange = updateCitation;
  form.addEventListener('invalid', event => {
    if (event.target.closest('details')) event.target.closest('details').open = true;
  }, true);
  drawer.oncancel = event => {
    event.preventDefault();
    if (!form.querySelector('button:disabled')) dismiss();
  };
  drawer.onclose = () => {
    if (focusBack?.isConnected) focusBack.focus();
    else $('#new-rule')?.focus();
  };
  form.querySelectorAll('[data-close]').forEach(button => { button.onclick = dismiss; });
  async function finish(message) {
    drawer.close();
    feedback($('#notice'), message);
    try { await onSaved(); }
    catch { feedback($('#notice'), message + '，列表刷新失败，请重新打开当前页面。', true); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const button = event.submitter;
    run(button, local, async () => {
      const data = values(form);
      if (!data.title.trim() || !data.level.trim()) throw Error('规则标题和规则级别不能为空。');
      const payload = {
        id: data.id, title: data.title, layer: data.layer, level: data.level, status: 'DRAFT',
        tags: separated(data.tags), body: data.body,
        citation: { source: data.source, clause: data.clause, effective_date: data.effective_date || undefined, quote: data.quote || undefined },
        relations,
      };
      const result = await api(node ? rulePath(node.id) : '/nodes', node ? 'PUT' : 'POST', payload);
      if (button.hasAttribute('data-publish')) {
        try {
          await api(rulePath(result.id) + '/status', 'PATCH', { status: 'ACTIVE' });
        } catch (error) {
          await onSaved();
          throw Error('草稿已保存，发布失败。' + error.message);
        }
        await finish('发布成功，MCP 已可查询。');
      } else await finish(node ? '草稿已保存' : '草稿已创建');
    });
  };
  const deprecate = $('[data-deprecate]', form);
  if (deprecate) deprecate.onclick = () => {
    if (confirm(`停用「${node.title}」？当前表单中未保存的编辑会丢失。`)) {
      run(deprecate, local, async () => {
        await api(rulePath(node.id) + '/status', 'PATCH', { status: 'DEPRECATED' });
        await finish('规则已停用');
      });
    }
  };
  const remove = $('[data-delete]', form);
  if (remove) remove.onclick = () => {
    if (confirm(`删除「${node.title}」？删除后无法在工作台恢复。`)) {
      run(remove, local, async () => { await api(rulePath(node.id), 'DELETE'); await finish('规则已删除'); });
    }
  };
  drawer.showModal();
  form.elements.title.focus();
}

async function miner(page) {
  const { layers } = await api('/config/layers');
  if (!page.isConnected) return;
  page.innerHTML = `<div class="two-columns">
    <form class="panel stack">
      <h2>上传文档</h2>
      <div class="file-box">${field('选择文件', input('file', '', 'type="file" accept=".md,.txt,.pdf,.docx" required'))}
        <p class="help">支持 Markdown、TXT、PDF、DOCX。单次请求上限 20 MB。</p></div>
      <div class="fields">
        ${field('目标逻辑层', `<select name="layer">${layerOptions(layers)}</select>`)}
        ${field('业务标签', input('tags', '', 'placeholder="用逗号分隔"'))}
        ${field('来源名称', input('sourceName', '', 'placeholder="默认使用文件名"'))}
        ${field('生效日期', input('effectiveDate', '', 'type="date"'))}
      </div>
      <div class="actions"><button class="primary" type="submit">提取规则草稿</button></div>
    </form>
    <section class="panel stack"><h2>提取结果</h2><div class="result-list" aria-live="polite"><p class="help">上传文档后，可在这里逐条打开草稿审核。</p></div></section>
  </div>`;
  const form = $('form', page);
  const results = $('.result-list', page);
  let generated = [];
  function renderResults() {
    const remaining = generated.filter(node => node.status === 'DRAFT').length;
    results.innerHTML = `<p class="muted">${generated.length ? `共 ${generated.length} 条 · ${remaining} 条待审核` : '没有提取到可生成的规则。'}</p>` +
      generated.map(node => `<button data-review="${esc(node.id)}"><span>${esc(node.title)}</span>${badge(node.status)}</button>`).join('');
  }
  results.onclick = event => {
    const button = event.target.closest('[data-review]');
    if (!button) return;
    run(button, $('#notice'), async () => {
      const id = button.dataset.review;
      const allRules = await api('/nodes');
      const rule = allRules.find(item => item.id === id);
      if (!rule) throw Error('规则不存在');
      if (!page.isConnected || drawer.open) return;
      editRule(layers, allRules, rule, async () => {
        const all = await api('/nodes');
        generated = generated.map(node => all.find(item => item.id === node.id)).filter(Boolean);
        renderResults();
      });
    }, '加载草稿…');
  };
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, $('#notice'), async () => {
      const data = new FormData(form);
      if (data.get('file').size >= 20 * 1024 * 1024) throw Error('文件过大，请选择小于 20 MB 的文档。');
      data.set('tags', JSON.stringify(separated(data.get('tags'))));
      for (const key of ['sourceName', 'effectiveDate']) if (!data.get(key)) data.delete(key);
      const result = await api('/miner/upload', 'POST', data);
      generated = result.nodes;
      renderResults();
      if (page.isConnected) feedback($('#notice'), '文档提取已完成');
    }, '正在提取…');
  };
}

function lintResults(target, lint, heading) {
  target.innerHTML = `<h3>${esc(heading)}</h3>` + (lint.errors.length
    ? `<ul>${lint.errors.map(issue => `<li>${esc(issue.message)}</li>`).join('')}</ul>`
    : '<p class="help">校验通过。</p>');
}

async function query(page) {
  const config = await api('/config/layers');
  if (!page.isConnected) return;
  page.innerHTML = `<div class="two-columns">
    <section class="stack">
      <form class="panel stack">
        <h2>检索规则</h2>
        <div class="fields">
          ${field('检索方式', '<select name="mode"><option value="queryNodesWithContext">综合检索</option><option value="lookupByTags">按标签精确查找</option></select>')}
          ${field('检索词', input('query', '', 'placeholder="输入业务术语或场景"'), true)}
          ${field('代码路径', input('codePaths', '', 'placeholder="用逗号分隔"'), true)}
          ${field('业务标签', input('tags', '', 'placeholder="用逗号分隔"'), true)}
          ${field('逻辑层', `<select name="layer">${option('', '全部逻辑层')}${layerOptions(config.layers)}</select>`)}
          ${field('排序候选数量', input('limit', '30', 'type="number" min="0" max="1000"'))}
          ${checkbox('includeDrafts', '包含草稿', false)}
          ${checkbox('includeGlobal', '包含全局规则', true)}
        </div>
        <div class="actions"><button class="primary" type="submit">执行检索</button></div>
      </form>
      <section class="panel stack" id="query-results" hidden></section>
    </section>
    <section class="panel stack">
      <h2>索引维护</h2><p class="help">检查规则字段与关联关系，或重新生成索引。</p>
      <div class="actions"><button data-lint>校验规则库</button><button data-rebuild>重建索引</button></div>
      <div id="lint-results" aria-live="polite"></div>
    </section>
  </div>`;
  const form = $('form', page);
  const output = $('#query-results', page);
  function setMode() {
    const exact = form.elements.mode.value === 'lookupByTags';
    for (const name of ['query', 'codePaths', 'layer', 'limit', 'includeDrafts']) {
      form.elements[name].disabled = exact;
      form.elements[name].closest('label').hidden = exact;
    }
    form.elements.includeGlobal.closest('label').hidden = !exact;
  }
  form.elements.mode.onchange = setMode;
  setMode();
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, $('#notice'), async () => {
      const data = values(form);
      const request = { mode: data.mode, tags: separated(data.tags) };
      if (data.mode === 'lookupByTags') request.includeGlobal = form.elements.includeGlobal.checked;
      else Object.assign(request, { query: data.query, code_paths: separated(data.codePaths), layers: data.layer ? [data.layer] : undefined,
        limit: data.limit === '' ? undefined : Number(data.limit), includeDrafts: form.elements.includeDrafts.checked });
      const result = await api('/query', 'POST', request);
      const nodes = Array.isArray(result) ? result : result.nodes;
      output.hidden = false;
      output.innerHTML = `<h2>检索结果 · ${nodes.length} 条</h2>` +
        (result.conflicts ?? []).map(item => `<div class="feedback error">${esc(item.nodes.map(node => node.title).join(' / '))}<p>${esc(item.layers.map(layer => layer.name + '（优先级 ' + layer.priority + '）').join(' · '))}</p></div>`).join('') +
        nodes.map(node => `<details class="rule-result"><summary>${esc(node.title)} · ${esc(node.id)}</summary>${tags(node.tags)}
          <pre>${esc(node.body)}</pre>
          ${node.citation.source ? `<p class="muted">${esc(node.citation.source)} · ${esc(node.citation.clause)}</p>` : ''}
          <div class="actions"><button data-edit="${esc(node.id)}">编辑规则</button></div></details>`).join('') +
        (!nodes.length ? '<p class="help">没有匹配的规则，请检查标签或适用场景。</p>' : '');
    }, '正在检索…');
  };
  output.onclick = event => {
    const button = event.target.closest('[data-edit]');
    if (button) run(button, $('#notice'), async () => {
      const allRules = await api('/nodes');
      const rule = allRules.find(item => item.id === button.dataset.edit);
      if (!rule) throw Error('规则不存在');
      if (!page.isConnected || drawer.open) return;
      editRule(config.layers, allRules, rule, async () => {
        output.hidden = true;
      });
    }, '加载规则…');
  };
  const lintOutput = $('#lint-results', page);
  const lint = $('[data-lint]', page);
  const rebuild = $('[data-rebuild]', page);
  lint.onclick = () => run(lint, $('#notice'), async () => {
    const result = await api('/lint');
    lintResults(lintOutput, result, result.valid ? '校验结果' : '发现需要修正的问题');
  });
  rebuild.onclick = () => run(rebuild, $('#notice'), async () => {
    lintOutput.replaceChildren();
    const result = await api('/index/rebuild', 'POST');
    lintResults(lintOutput, result.lint, `索引已重建 · ${result.manifest.length} 条规则`);
  }, '正在重建…');
}


function layerEditor(layer = {}) {
  return `<fieldset class="layer-card stack">
    <legend>${esc(layer.name || '新逻辑层')}</legend>
    <div class="fields">
      ${field('层 ID', input('id', layer.id, 'required pattern="[A-Za-z0-9_\\-]+"'))}
      ${field('名称', input('name', layer.name, 'required'))}
      ${field('干预模式', `<select name="mode">${['ADVISORY', 'GUIDANCE', 'BASELINE'].map(mode => option(mode, mode)).join('')}</select>`)}
      ${field('优先级', input('priority', layer.priority ?? 100, 'type="number" step="any" required'))}
      ${field('说明', input('description', layer.description), true)}
      ${checkbox('business', '面向业务侧', !layer.audience || layer.audience.includes('business'))}
      ${checkbox('dev', '面向研发侧', layer.audience?.includes('dev'))}
      ${checkbox('require_review', '规则发布前需要审核', layer.require_review !== false)}
      ${checkbox('require_citation', '要求填写引用', layer.require_citation)}
      ${checkbox('enable_tag_lookup', '允许标签精确查找', layer.enable_tag_lookup)}
    </div>
    <div><button type="button" class="quiet danger" data-remove-layer>移除逻辑层</button></div>
  </fieldset>`;
}

async function settings(page) {
  const [config, model, nodes] = await Promise.all([
    api('/config/layers'), api('/config/model'), api('/nodes'),
  ]);
  if (!page.isConnected) return;
  page.innerHTML = `<div class="two-columns">
    <form class="panel stack" id="layer-form">
      <h2>逻辑层</h2>
      ${field('工作区名称', input('project', config.project, 'required'))}
      ${checkbox('allow_draft_write', '允许 Agent 提交待审草稿', config.allow_draft_write)}
      <div id="layer-list" class="stack"></div>
      <div class="actions"><button type="submit" class="primary">保存逻辑层</button><button type="button" id="add-layer">＋ 添加逻辑层</button></div>
      <div class="feedback" role="status" hidden></div>
    </form>
    <div class="stack">
      <form class="panel stack" id="model-form">
        <h2>模型连接</h2>
        ${checkbox('enabled', '启用 OpenAI 兼容模型', model.enabled)}
        ${field('服务地址', input('baseUrl', model.baseUrl, 'type="url" placeholder="https://example.com/v1"'))}
        ${field('API Key', input('apiKey', '', 'type="password" autocomplete="new-password" placeholder="' + (model.apiKey ? '已配置，留空保留' : '输入 API Key') + '"'))}
        ${checkbox('clearKey', '清除已保存的 API Key', false)}
        <div class="fields">
          ${field('对话模型', input('chatModel', model.chatModel))}
          ${field('向量模型', input('embeddingModel', model.embeddingModel))}
        </div>
        <div class="actions"><button type="submit" class="primary">保存模型配置</button></div>
        <div class="feedback" role="status" hidden></div>
      </form>
    </div>
  </div>`;
  const layerForm = $('#layer-form', page);
  const layerList = $('#layer-list', page);
  const layerFeedback = $('.feedback', layerForm);
  const used = new Set(nodes.map(node => node.layer));
  function addLayer(layer) {
    layerList.insertAdjacentHTML('beforeend', layerEditor(layer));
    const item = layerList.lastElementChild;
    $('[name=mode]', item).value = layer?.mode ?? 'BASELINE';
    if (used.has(layer?.id)) $('[name=id]', item).readOnly = true;
    $('[data-remove-layer]', item).onclick = () => {
      if (used.has(layer?.id)) return feedback(layerFeedback, '此逻辑层下还有规则，请先移动或删除相关规则。', true);
      if (layerList.children.length === 1) return feedback(layerFeedback, '至少保留一个逻辑层。', true);
      item.remove();
      feedback(layerFeedback);
    };
    return item;
  }
  config.layers.forEach(addLayer);
  $('#add-layer', page).onclick = () => $('[name=id]', addLayer()).focus();
  layerForm.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, layerFeedback, async () => {
      const layers = [...layerList.children].map(item => {
        const get = name => $(`[name=${name}]`, item);
        return {
          id: get('id').value, name: get('name').value, mode: get('mode').value,
          priority: Number(get('priority').value), description: get('description').value,
          audience: ['business', 'dev'].filter(name => get(name).checked),
          require_review: get('require_review').checked, require_citation: get('require_citation').checked, enable_tag_lookup: get('enable_tag_lookup').checked,
        };
      });
      const result = await api('/config/layers', 'PUT', { ...config, project: layerForm.elements.project.value, allow_draft_write: layerForm.elements.allow_draft_write.checked, layers });
      if (page.isConnected) $('#workspace').textContent = result.project;
      [...layerList.children].forEach((item, i) => { $('legend', item).textContent = result.layers[i].name; });
      feedback(layerFeedback, '逻辑层已保存');
    });
  };

  const modelForm = $('#model-form', page);
  modelForm.onsubmit = event => {
    event.preventDefault();
    const target = $('.feedback', modelForm);
    run(event.submitter, target, async () => {
      const { apiKey, clearKey, enabled, ...data } = values(modelForm);
      const result = await api('/config/model', 'PUT', {
        ...data, enabled: Boolean(enabled), apiKey: clearKey ? '' : apiKey || undefined,
      });
      modelForm.elements.apiKey.value = '';
      modelForm.elements.apiKey.placeholder = result.apiKey ? '已配置，留空保留' : '输入 API Key';
      modelForm.elements.clearKey.checked = false;
      feedback(target, '模型配置已保存');
    });
  };
}

function exchange(page) {
  page.innerHTML = `<div class="two-columns">
    <form class="panel stack">
      <h2>导入结构化规则</h2>
      <p class="help">支持带 YAML 文件头的 Markdown 和本系统导出的 ZIP。规则按目标层的审核设置处理。</p>
      ${field('规则文件', '<input name="file" type="file" accept=".md,.zip" required>')}
      <div class="actions"><button class="primary" type="submit">导入规则</button><a class="button" href="#nodes" data-review hidden>查看待审规则</a></div>
    </form>
    <section class="panel stack"><h2>导出规则包</h2>
      <p class="help">ZIP 包含规则和逻辑层配置。有待审修订时，规则包包含当前已发布版本。</p>
      <div><a class="button" href="/api/rules/export" download>下载 ZIP</a></div>
    </section>
  </div>`;
  const form = $('form', page);
  form.onsubmit = event => {
    event.preventDefault();
    run(event.submitter, $('#notice'), async () => {
      const file = form.elements.file.files[0];
      const result = await api('/rules/import?' + new URLSearchParams({ filename: file.name }), 'POST', file);
      if (!page.isConnected) return;
      $('[data-review]', page).hidden = result.pending === 0;
      feedback($('#notice'), `新增 ${result.created}，修订 ${result.revised}，跳过 ${result.skipped}。待审核 ${result.pending}，已发布 ${result.published}。`);
    }, '正在导入…');
  };
  $('[data-review]', page).onclick = () => {
    Object.assign(ruleFilters, { q: '', layer: '', tag: '', status: 'DRAFT' });
  };
}

async function navigate() {
  const hash = location.hash.slice(1);
  const tab = Object.hasOwn(pages, hash) ? hash : 'nodes';
  const [title, description] = pages[tab];
  document.querySelectorAll('[data-tab]').forEach(link => {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $('#title').textContent = title;
  $('#description').textContent = description;
  $('#actions').replaceChildren();
  feedback($('#notice'));
  const page = document.createElement('div');
  page.innerHTML = '<p class="empty" role="status">正在加载…</p>';
  view.replaceChildren(page);
  try {
    await { nodes: rules, miner, query, config: settings, exchange }[tab](page, $('#actions'));
  } catch (error) {
    if (!page.isConnected) return;
    page.innerHTML = '<section class="panel stack"><p>页面加载失败，请重试。</p><div><button>重新加载</button></div></section>';
    $('button', page).onclick = navigate;
    feedback($('#notice'), error.message, true);
  }
}

api('/config/layers').then(config => { $('#workspace').textContent = config.project; }).catch(() => {});
window.addEventListener('hashchange', navigate);
navigate();
