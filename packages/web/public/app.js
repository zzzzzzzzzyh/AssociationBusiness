const $=s=>document.querySelector(s),view=$('#view');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pretty=v=>JSON.stringify(v,null,2);
async function api(path,method='GET',data){const r=await fetch('/api'+path,{method,...(data instanceof FormData?{body:data}:data===undefined?{}:{headers:{'Content-Type':'application/json'},body:pretty(data)})});const v=await r.json();if(!r.ok)throw Error(pretty(v));return v;}
function notice(v,error=false){$('#notice').className=error?'error':'';$('#notice').textContent=typeof v==='string'?v:pretty(v);}
function act(id,fn){$(id).onclick=async()=>{try{await fn();}catch(e){notice(e.message,true);}};}
function editor(id,value){return `<textarea id="${id}" spellcheck="false" aria-label="${id}">${esc(pretty(value))}</textarea>`;}
const read=id=>JSON.parse($('#'+id).value);
let current='nodes';
async function show(tab){current=tab;notice('');document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));$('#title').textContent=$(`[data-tab="${tab}"]`).textContent;view.innerHTML='正在加载…';
if(tab==='nodes'){
view.innerHTML='<div class="toolbar"><input id="q" placeholder="搜索规则"><input id="layer" placeholder="层 ID"><select id="status"><option value="">全部状态</option><option>DRAFT</option><option>ACTIVE</option><option>DEPRECATED</option></select><input id="tag" placeholder="标签"><button id="filter">筛选</button><button id="new">新建规则</button></div><div id="list"></div><div id="detail"></div>';
async function list(){const params=new URLSearchParams(['q','layer','status','tag'].map(k=>[k,$('#'+k).value]));const ns=await api('/nodes?'+params);$('#list').innerHTML=ns.map(n=>`<article><span class="badge">${esc(n.status)}</span> <span class="muted">${esc(n.layer)} · ${esc(n.id)}</span><h3>${esc(n.title)}</h3><p>${esc(n.summary)}</p><button data-edit="${esc(n.id)}">编辑 / 审核</button></article>`).join('')||'<p>没有匹配节点</p>';document.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>edit(ns.find(n=>n.id===b.dataset.edit)));}
function edit(node){const existing=!!node;node=node||{id:'RULE-'+Date.now(),layer:'business-baseline',title:'新规则',level:'INVARIANT',status:'DRAFT',tags:[],context_match:{},invariants:[],alternatives:[],citation:{source:'',clause:''},relations:{depends_on:[],conflicts_with:[]},body:''};$('#detail').innerHTML='<article><h2>规则编辑</h2><p class="editor-help">编辑 JSON：tags 标签、context_match 适用画像、invariants 不变量、alternatives 替代方案、citation 引用、relations 依赖与冲突，以及 body 正文。启用审核的逻辑层会先保存待审草稿。已有生效规则在修订发布前继续生效。</p>'+editor('node',node)+'<div class="toolbar"><button id="save">保存</button>'+(existing?(node.status==='ACTIVE'?'':'<button id="approve">发布已保存的规则</button>')+'<a download href="/api/rules/export/'+encodeURIComponent(node.id)+'">导出 Markdown</a><button id="deprecate">停用规则</button><button class="danger" id="delete">删除</button>':'')+'</div></article>';act('#save',async()=>{const saved=await api(existing?'/nodes/'+encodeURIComponent(node.id):'/nodes',existing?'PUT':'POST',read('node'));await list();edit(saved);notice(saved.status==='DRAFT'?'已保存草稿。':'规则已发布。');});if(existing){for(const [id,status] of [['approve','ACTIVE'],['deprecate','DEPRECATED']])if($('#'+id))act('#'+id,async()=>{await api('/nodes/'+encodeURIComponent(node.id)+'/status','PATCH',{status});await list();edit(await api('/nodes/'+encodeURIComponent(node.id)));notice(status==='ACTIVE'?'发布成功，MCP 已可查询。':'规则已停用。');});act('#delete',async()=>{if(confirm('删除此规则？')){notice(await api('/nodes/'+encodeURIComponent(node.id),'DELETE'));$('#detail').innerHTML='';await list();}});}}
act('#filter',list);act('#new',()=>edit());await list();
}else if(tab==='miner'){
const layers=await api('/config/layers');view.innerHTML='<article><h2>文档拆卡 · Document Miner</h2><p class="muted">与 mine:doc 相同的提取流程。目标层的审核设置决定提取后进入待审队列还是直接发布。</p><label>文件 <input id="file" type="file" accept=".md,.txt,.pdf,.docx"></label><label>目标层 <select id="upload-layer">'+layers.layers.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')+'</select></label><label>标签 <input id="tags" placeholder="policy, membership"></label><label>来源名称 <input id="source"></label><label>生效日期 <input id="date" type="date"></label><button id="upload">上传并提取规则</button><button id="review-upload" hidden>前往待审规则</button><pre id="result"></pre></article>';act('#upload',async()=>{const file=$('#file').files[0];if(!file)throw Error('请选择文档');const form=new FormData();form.append('file',file);form.append('layer',$('#upload-layer').value);form.append('tags',pretty($('#tags').value.split(',').map(t=>t.trim()).filter(Boolean)));if($('#source').value)form.append('sourceName',$('#source').value);if($('#date').value)form.append('effectiveDate',$('#date').value);notice('正在提取文档…');const result=await api('/miner/upload','POST',form);$('#result').textContent=pretty(result);const pending=result.nodes.filter(n=>n.status==='DRAFT').length;$('#review-upload').hidden=pending===0;notice(`提取完成，共 ${result.nodes.length} 张规则卡，其中 ${pending} 张待审核。`);});act('#review-upload',async()=>{await show('nodes');$('#status').value='DRAFT';$('#filter').click();});
 }else if(tab==='exchange'){
  view.innerHTML=`<article>
    <h2>导入结构化规则</h2>
    <p class="muted">选择带 YAML 文件头的 Markdown 或本系统导出的 ZIP。导入保留规则 ID，并按目标层的审核设置处理。</p>
    <label>规则文件 <input id="exchange-file" type="file" accept=".md,.zip"></label>
    <div class="toolbar">
      <button id="import-rules">导入规则</button>
      <button id="review-import" hidden>查看待审规则</button>
    </div>
  </article><article>
    <h2>导出规则包</h2>
    <p class="muted">ZIP 包含逻辑层配置和规则 Markdown。对有待审修订的规则，规则包导出当前已发布版本。</p>
    <a href="/api/rules/export" download>下载 ZIP</a>
  </article>`;
  act('#import-rules',async()=>{
    const file=$('#exchange-file').files[0];
    if(!file)throw Error('请选择规则文件');
    const button=$('#import-rules');
    button.disabled=true;
    try{
      const response=await fetch('/api/rules/import?'+new URLSearchParams({filename:file.name}),{method:'POST',body:file});
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      if(current!=='exchange')return;
      $('#review-import').hidden=result.pending===0;
      notice(`导入完成：新增 ${result.created}，修订 ${result.revised}，跳过 ${result.skipped}。待审核 ${result.pending}，已发布 ${result.published}。`);
    }finally{button.disabled=false;}
  });
  act('#review-import',async()=>{await show('nodes');$('#status').value='DRAFT';$('#filter').click();});
}else if(tab==='config'){
const [layers,contexts,model]=await Promise.all([api('/config/layers'),api('/config/contexts'),api('/config/model')]);view.innerHTML='<article><h2>逻辑层配置</h2>'+editor('layers',layers)+'<button id="save-layers">保存层配置</button></article><article><h2>上下文画像 · contexts/*.yaml</h2><select id="profiles"><option value="">新建画像</option>'+contexts.map((p,i)=>`<option value="${i}">${esc(p.name)}</option>`).join('')+'</select>'+editor('profile',{name:'new-profile',description:'',profile:{}})+'<button id="save-profile">保存画像</button></article><article><h2>OpenAI 兼容模型</h2><p class="muted">apiKey 为 ******** 时保留原密钥；设置为空字符串会清除密钥。enabled=false 使用本地检索。</p>'+editor('model',model)+'<button id="save-model">保存模型配置</button></article>';$('#profiles').onchange=()=>{$('#profile').value=pretty(contexts[$('#profiles').value]||{name:'new-profile',description:'',profile:{}});};for(const [id,path,method] of [['layers','/config/layers','PUT'],['profile','/config/contexts','POST'],['model','/config/model','PUT']])act('#save-'+id,async()=>notice(await api(path,method,read(id))));
}else{
view.innerHTML='<article><h2>查询测试 Playground</h2><p class="muted">mode 可选 queryNodesWithContext 或 lookupByTags；context 为上下文画像。</p>'+editor('query',{mode:'queryNodesWithContext',query:'',tags:[],context:{},limit:30})+'<button id="run">执行查询</button><pre id="output"></pre></article><article><h2>知识库校验与索引</h2><div class="toolbar"><button id="lint">运行 Schema Linter</button><button id="rebuild">重建索引</button></div><pre id="lint-output"></pre></article>';act('#run',async()=>{$('#output').textContent=pretty(await api('/query','POST',read('query')));});act('#lint',async()=>{$('#lint-output').textContent=pretty(await api('/lint'));});act('#rebuild',async()=>{$('#lint-output').textContent=pretty(await api('/index/rebuild','POST'));});
}}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>show(b.dataset.tab).catch(e=>notice(e.message,true)));show(current).catch(e=>notice(e.message,true));
