/* Keep the chat inside the visible viewport when a mobile keyboard opens. */
(() => {
  'use strict';
  const root=document.documentElement;
  const conversation=document.querySelector('#conversation');
  const input=document.querySelector('#answer');
  const editorSearch=document.querySelector('#editor-query');
  const composer=document.querySelector('#composer-area');
  const viewport=window.visualViewport;
  let frame=0,followLatest=true,revealInput=false;
  let closedHeight=window.innerHeight,lastWidth=window.innerWidth;
  function update(){
    frame=0;
    // Pinch zoom should keep normal browser panning, not resize the whole chat.
    if(viewport&&Math.abs(viewport.scale-1)>0.05)return;
    const height=viewport?.height||window.innerHeight;
    const top=Math.max(0,viewport?.offsetTop||0);
    const replying=document.activeElement===input;
    const focused=replying||Boolean(editorSearch&&document.activeElement===editorSearch);
    if(Math.abs(window.innerWidth-lastWidth)>40){closedHeight=window.innerHeight;lastWidth=window.innerWidth;}
    if(!focused)closedHeight=Math.max(window.innerHeight,height);
    else closedHeight=Math.max(closedHeight,height);
    const stick=followLatest||revealInput;
    root.style.setProperty('--app-viewport-height',`${height}px`);
    root.style.setProperty('--app-viewport-top',`${top}px`);
    root.classList.toggle('keyboard-open',focused&&(Math.max(closedHeight,window.innerHeight)-height>120||height<300));
    root.classList.toggle('compact-viewport',height<300);
    if(stick&&(!focused||replying)){conversation.scrollTop=conversation.scrollHeight;followLatest=true;}
    revealInput=false;
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update);}
  conversation.addEventListener('scroll',()=>{
    followLatest=conversation.scrollHeight-conversation.clientHeight-conversation.scrollTop<48;
  },{passive:true});
  input.addEventListener('focus',()=>{revealInput=true;schedule();});
  input.addEventListener('blur',schedule);
  editorSearch?.addEventListener('focus',schedule);
  editorSearch?.addEventListener('blur',schedule);
  window.addEventListener('resize',schedule,{passive:true});
  viewport?.addEventListener('resize',schedule,{passive:true});
  viewport?.addEventListener('scroll',schedule,{passive:true});
  if(typeof ResizeObserver==='function'){
    const observer=new ResizeObserver(schedule);
    observer.observe(composer);
    observer.observe(conversation);
  }
  schedule();
})();
