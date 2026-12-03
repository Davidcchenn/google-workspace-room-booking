const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const code = readFileSync(join(__dirname, '../apps-script/Code.gs'), 'utf8');
const slot = (Math.floor(Date.now()/1800000)+4)*1800000;

function setup() {
  const props = new Map(Object.entries({ ALLOWED_DOMAIN:'example.org',
    ROOMS_JSON: JSON.stringify([{id:'fern',name:'Fern',calendarId:'room@example.org',timeZone:'Etc/UTC'}]) }));
  const events = new Map();
  const state = { email:'alex@example.org', locked:false, loseResponse:false, events };
  const api = vm.createContext({
    Session:{getActiveUser:()=>({getEmail:()=>state.email})},
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>props.get(k), setProperty:(k,v)=>props.set(k,v), deleteProperty:k=>props.delete(k),
      getProperties:()=>Object.fromEntries(props),getKeys:()=>[...props.keys()]
    })},
    Utilities:{getUuid:()=>require('node:crypto').randomUUID(),parseDate:d=>new Date(d+'T00:00:00Z')},
    ScriptApp:{getOAuthToken:()=>'test-token'},
    LockService:{getScriptLock:()=>({
      waitLock:()=>{ assert.equal(state.locked,false); state.locked=true; },
      releaseLock:()=>{ assert.equal(state.locked,true); state.locked=false; }
    })},
    UrlFetchApp:{fetch:(url, options)=>{
      let status=200, data;
      const id=new URL(url).pathname.split('/').pop();
      if(options.method==='post') {
        assert.equal(state.locked,true);
        const event=JSON.parse(options.payload);
        if(events.has(event.id)) status=409;
        else { events.set(event.id,event); data=event; }
        if(state.loseResponse) { state.loseResponse=false; throw Error('Response lost'); }
      } else if(options.method==='delete') {
        assert.equal(state.locked,true);
        status=events.delete(id)?204:404;
      } else if(id==='events') data={items:[...events.values()]};
      else { data=events.get(id); if(!data) status=404; }
      return { getResponseCode:()=>status,getContentText:()=>JSON.stringify(data)||'' };
    }}
  });
  vm.runInContext(code,api);
  return {api,state};
}

test('two users requesting one slot produce one reservation, and only the owner can cancel',()=>{
  const {api,state}=setup();
  assert.equal(api.changeBooking('fern',slot,'book'),'Booked');
  state.email='blair@example.org';
  assert.throws(()=>api.changeBooking('fern',slot,'book'),/Another user/);
  assert.throws(()=>api.changeBooking('fern',slot,'cancel'),/Another user/);
  assert.equal(api.getAvailability('fern',[slot])[0],'busy');
  state.email='alex@example.org';
  assert.equal(api.getAvailability('fern',[slot])[0],'mine');
  api.changeBooking('fern',slot,'book');
  assert.equal(state.events.size,1);
  api.changeBooking('fern',slot,'cancel');
  api.changeBooking('fern',slot,'cancel');
  assert.equal(state.events.size,0);
  assert.equal(api.getAvailability('fern',[slot])[0],'free');
});

test('retry after a lost Calendar response reuses the same event',()=>{
  const {api,state}=setup(); state.loseResponse=true;
  assert.throws(()=>api.changeBooking('fern',slot,'book'),/Response lost/);
  assert.equal(api.getAvailability('fern',[slot])[0],'pending');
  assert.equal(api.changeBooking('fern',slot,'book'),'Booked');
  assert.equal(state.events.size,1);
  assert.equal(state.locked,false);
});

test('overlapping Calendar events block booking, while adjacent and transparent events do not',()=>{
  const {api,state}=setup();
  const event={id:'external',start:{dateTime:new Date(slot-60000).toISOString()},end:{dateTime:new Date(slot+60000).toISOString()}};
  state.events.set(event.id,event);
  assert.throws(()=>api.changeBooking('fern',slot,'book'),/busy/);
  event.end.dateTime=new Date(slot).toISOString();
  assert.equal(api.getAvailability('fern',[slot])[0],'free');
  event.end.dateTime=new Date(slot+60000).toISOString(); event.transparency='transparent';
  assert.equal(api.changeBooking('fern',slot,'book'),'Booked');
});

test('an all-day event blocks the room',()=>{
  const {api,state}=setup(); const day=new Date(slot).toISOString().slice(0,10);
  const next=new Date(slot+86400000).toISOString().slice(0,10);
  state.events.set('away',{id:'away',start:{date:day},end:{date:next}});
  assert.equal(api.getAvailability('fern',[slot])[0],'busy');
});

test('rejects wrong domain, anonymous users, unknown rooms and invalid slot times',()=>{
  const {api,state}=setup();
  for(const email of ['outside@example.net','']) {
    state.email=email; assert.throws(()=>api.getRooms(),/workspace/);
  }
  state.email='alex@example.org';
  assert.throws(()=>api.changeBooking('other',slot,'book'),/Unknown room/);
  for(const t of [slot+1,slot-86400000,slot+61*86400000]) {
    assert.throws(()=>api.changeBooking('fern',t,'book'),/future/);
  }
  assert.throws(()=>api.getAvailability('fern',[slot,slot+1]),/Invalid schedule/);
});
