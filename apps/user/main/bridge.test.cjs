'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const file=require.resolve('./bridge.cjs'), realRequire=createRequire(file);
function fixture(options={}){
 const calls=[];let serial=null, usbError=null;
 const stream=(port)=>Object.assign(new EventEmitter(),{port,closed:false,
  write(){queueMicrotask(()=>this.emit('data',Buffer.from('@AIC {"t":"pong","fw":"0.1.4"}\n')));},
  close(){if(!this.closed){this.closed=true;this.emit('close');}}
 });
 const ble=stream('BLE:test'),usb=stream('COM3');
 const transports={findSerial:async()=>{calls.push('findUsb');if(usbError)throw usbError;return serial;},
  openSerial:async()=>{calls.push('openUsb');return usb;},
  openBluetooth:async()=>{calls.push('openBluetooth');return ble;}};
 const sandbox={module:{exports:{}},require:n=>n==='./transports.cjs'?transports:realRequire(n),Buffer,performance,console,
  setTimeout,clearTimeout,setImmediate,setInterval:()=>0,clearInterval(){}};
 vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nmodule.exports.Device=Device;',sandbox,{filename:file});
 const dev=new sandbox.module.exports.Device(()=>{},options);
 return {dev,usb,ble,calls,setSerial:p=>{serial=p;},failUsb:()=>{usbError=Error('Serial unavailable');}};
}
const settle=()=>new Promise(setImmediate);
test('automatic connection opens USB before attempting Bluetooth',async()=>{
 const f=fixture();f.setSerial('COM3');await f.dev.tick();await settle();
 assert.equal(f.dev.stream,f.usb);assert.ok(!f.calls.includes('openBluetooth'));f.dev.stop();
});
test('automatic connection falls back to Bluetooth when USB is absent or discovery fails',async()=>{
 for(const failure of [false,true]){const f=fixture();if(failure)f.failUsb();await f.dev.tick();await settle();
 assert.equal(f.dev.stream,f.ble);f.dev.stop();}
});
test('a plugged USB Companion is verified before the Bluetooth connection is replaced',async()=>{
 const f=fixture();await f.dev.tick();await settle();f.setSerial('COM3');
 let probed=false;const write=f.usb.write;f.usb.write=function(){if(!probed){assert.equal(f.dev.stream,f.ble);assert.equal(f.ble.closed,false);probed=true;}write.call(this);};
 await f.dev.tick();await settle();assert.ok(probed);assert.equal(f.dev.stream,f.usb);assert.equal(f.ble.closed,true);f.ble.emit('data',Buffer.from('@AIC {"t":"pong","fw":"stale"}\n'));assert.equal(f.dev.info.fw,'0.1.4');f.dev.stop();
});
test('USB probing failure leaves the working Bluetooth connection intact',async()=>{
 const f=fixture();await f.dev.tick();await settle();f.setSerial('COM3');f.usb.write=function(){this.close();};
 await f.dev.tick();assert.equal(f.dev.stream,f.ble);assert.equal(f.ble.closed,false);assert.ok(f.dev.ignored.has('COM3'));f.dev.stop();
});
test('handoff waits for updates, approvals, recordings and speech processing',async()=>{
 const guards=[d=>{d.update.state.state='running';},d=>{d.waiters.set(1,()=>{});},d=>{d.info.pending=1;},
  d=>{d.voice.agent={recording:{}};},d=>{d.voice.agent={busy:true};},d=>{d.voice.commands={session:0};},d=>{d.voice.commands={processing:true};}];
 for(const busy of guards){const f=fixture();await f.dev.tick();await settle();f.setSerial('COM3');busy(f.dev);
 await f.dev.tick();assert.equal(f.dev.stream,f.ble);assert.ok(!f.calls.includes('openUsb'));
 f.dev.voice={};f.dev.waiters.clear();f.dev.stop();}
});
test('a new recording during USB verification defers the handoff',async()=>{
 const f=fixture();await f.dev.tick();await settle();f.setSerial('COM3');const write=f.usb.write;
 f.usb.write=function(){f.dev.voice.agent={recording:{}};write.call(this);};
 await f.dev.tick();assert.equal(f.dev.stream,f.ble);assert.equal(f.usb.closed,true);f.dev.voice={};f.dev.stop();
});
test('stopping during a USB probe closes both streams and cannot resurrect the bridge',async()=>{
 const f=fixture();await f.dev.tick();await settle();f.setSerial('COM3');f.usb.write=()=>queueMicrotask(()=>f.dev.stop());
 await f.dev.tick();assert.equal(f.dev.stream,null);assert.ok(f.usb.closed&&f.ble.closed);
});
test('unplugging USB resumes automatic Bluetooth discovery',async()=>{
 const f=fixture();f.setSerial('COM3');await f.dev.tick();await settle();f.setSerial(null);f.usb.close();await settle();await settle();
 assert.equal(f.dev.stream,f.ble);f.dev.stop();
});
