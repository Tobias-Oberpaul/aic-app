'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');const {createRequire}=require('node:module');
const file=require.resolve('./config.cjs'),realRequire=createRequire(file);
test('legacy single-transport preferences migrate to automatic and cannot be restored by saving',()=>{
 for(const transport of ['usb','ble','auto',null]){
  let written;const saved={transport,voiceCommands:true};
  const storage={...fs,readFileSync:()=>JSON.stringify(saved),mkdirSync(){},writeFileSync:(p,s)=>{written=JSON.parse(s);}};
  const sandbox={module:{exports:{}},__dirname:__dirname,process,require:n=>n==='node:fs'?storage:n==='electron'?{app:{getPath:()=>__dirname}}:realRequire(n)};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),sandbox,{filename:file});
  const cfg=sandbox.module.exports;assert.equal(cfg.load().transport,'auto');
  cfg.save({transport:'ble',voiceCommands:false});assert.equal(written.transport,'auto');assert.equal(written.voiceCommands,false);
 }
});
