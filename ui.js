const TOOL_NAMES={select:'Déplacement',draw:'Pinceau',realbrush:'Pinceau réaliste',stamp:'Tampon de duplication',heal:'Correcteur',smarteraser:'Gomme intelligente',wand:'Baguette magique',colorrange:'Plage de couleurs',pen:'Plume',crop:'Recadrage',perspective:'Perspective',rect:'Rectangle',circle:'Ellipse',triangle:'Triangle',line:'Ligne'};
function refreshOptions(){
  document.getElementById('opt-name').textContent=TOOL_NAMES[currentTool]||'Texte';
  document.querySelectorAll('.ps-opt[data-tools]').forEach(el=>el.classList.toggle('on',el.dataset.tools.split(' ').includes(currentTool)));
}
function refreshValues(){document.querySelectorAll('.v[data-for]').forEach(s=>{s.textContent=document.getElementById(s.dataset.for).value});}
['setTool','activateSelectToolKeepSelection'].forEach(n=>{const f=window[n];window[n]=function(){const r=f.apply(this,arguments);refreshOptions();return r;};});
function openExport(){document.getElementById('export-dlg').showModal();}
document.querySelectorAll('.ps-menu').forEach(m=>{
  m.addEventListener('click',e=>{if(e.target.closest('.ps-drop')){m.classList.add('shut');document.activeElement.blur();}});
  m.addEventListener('mouseleave',()=>m.classList.remove('shut'));
});
document.addEventListener('input',refreshValues);
canvas.on('after:render',refreshValues);
refreshOptions();refreshValues();
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.matches('input[type=range],input[type=checkbox],input[type=color],select')&&!t.closest('dialog')){setTimeout(()=>t.blur(),0);}
});
document.getElementById('export-dlg').addEventListener('close',()=>document.activeElement.blur());
