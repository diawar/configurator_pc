'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function surface({visual=true,initialHeight=844}={}){
 const eventTarget=props=>({...props,events:{},addEventListener(name,fn){(this.events[name]??=[]).push(fn);},emit(name){for(const fn of this.events[name]||[])fn();}});
 const vars=new Map(),classes=new Set(),frames=[];
 const conversation=eventTarget({scrollHeight:1200,clientHeight:500,scrollTop:700});
 const input=eventTarget({}),composer={};
 const root={style:{setProperty:(key,value)=>vars.set(key,value)},classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name)}};
 const document={documentElement:root,activeElement:null,querySelector:key=>({'#conversation':conversation,'#answer':input,'#composer-area':composer})[key]};
 const viewport=visual?eventTarget({height:initialHeight,offsetTop:0,scale:1}):undefined;
 const window=eventTarget({innerHeight:initialHeight,innerWidth:390,visualViewport:viewport});
 const context=vm.createContext({document,window,requestAnimationFrame:fn=>{frames.push(fn);return frames.length;}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/viewport.js'),'utf8'),context);
 const flush=()=>{for(const fn of frames.splice(0))fn();};flush();
 return {document,window,viewport,conversation,input,vars,classes,flush,focus(){document.activeElement=input;input.emit('focus');flush();}};
}
test('keyboard shrinks visual viewport while layout remains full height and may pan',()=>{
 const s=surface();s.focus();s.viewport.height=480;s.viewport.offsetTop=100;s.viewport.emit('resize');s.flush();
 assert.equal(s.window.innerHeight,844);assert.equal(s.vars.get('--app-viewport-height'),'480px');
 assert.equal(s.vars.get('--app-viewport-top'),'100px');assert.ok(s.classes.has('keyboard-open'));
 assert.equal(s.conversation.scrollTop,s.conversation.scrollHeight);
});
test('content-resizing keyboards and keyboard close also restore the available height',()=>{
 const s=surface();s.focus();s.window.innerHeight=430;s.viewport.height=430;s.window.emit('resize');s.flush();
 assert.ok(s.classes.has('keyboard-open'));
 s.document.activeElement=null;s.input.emit('blur');s.window.innerHeight=844;s.viewport.height=844;s.viewport.offsetTop=0;s.viewport.emit('resize');s.flush();
 assert.equal(s.vars.get('--app-viewport-height'),'844px');assert.ok(!s.classes.has('keyboard-open'));
});
test('keyboard can close and reopen without blurring the reply field',()=>{
 const s=surface({initialHeight:480});s.focus();
 s.window.innerHeight=844;s.viewport.height=844;s.window.emit('resize');s.flush();
 assert.ok(!s.classes.has('keyboard-open'));
 s.window.innerHeight=480;s.viewport.height=480;s.window.emit('resize');s.flush();
 assert.ok(s.classes.has('keyboard-open'));
});
test('resizing preserves reading position until the reply field is explicitly focused',()=>{
 const s=surface();s.conversation.scrollTop=100;s.conversation.emit('scroll');
 s.viewport.height=600;s.viewport.emit('resize');s.flush();assert.equal(s.conversation.scrollTop,100);
 s.focus();assert.equal(s.conversation.scrollTop,1200);
});
test('pinch zoom does not shrink or reposition the chat layout',()=>{
 const s=surface();s.viewport.scale=2;s.viewport.height=422;s.viewport.offsetTop=80;s.viewport.emit('scroll');s.flush();
 assert.equal(s.vars.get('--app-viewport-height'),'844px');assert.equal(s.vars.get('--app-viewport-top'),'0px');
});
test('viewport fallback and short landscape space remain usable',()=>{
 const s=surface({visual:false});s.focus();s.window.innerWidth=844;s.window.innerHeight=240;s.window.emit('resize');s.flush();
 assert.equal(s.vars.get('--app-viewport-height'),'240px');assert.ok(s.classes.has('compact-viewport'));
 assert.ok(s.classes.has('keyboard-open'));
});
