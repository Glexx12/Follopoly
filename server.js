const express=require('express'),http=require('http'),fs=require('fs'),crypto=require('crypto');
const {Server}=require('socket.io');
const app=express(),srv=http.createServer(app),io=new Server(srv);
app.use(express.static(__dirname+'/public'));

const N=32, S=(n,p,c)=>({n,p,c,k:'st'}), X=(k,n)=>({k,n});
const TILES=[X('go','Salida'),S('Malecón',60,0),X('card','Suerte'),S('Las Peñas',70,0),X('tax','Peaje'),S('Urdesa',90,1),S('Alborada',100,1),X('card','Suerte'),
X('free','Parque Iguanas'),S('Salinas',120,2),S('Montañita',130,2),X('card','Suerte'),S('Ayampe',140,2),S('Manta',160,3),X('tax','Multa'),S('Bahía',170,3),
X('free','Feriado'),S('Baños',190,4),X('card','Suerte'),S('Puyo',200,4),S('Tena',210,4),X('card','Suerte'),S('Cuenca',240,5),S('Loja',250,5),
X('jail','Trancón'),S('Otavalo',280,6),S('Mitad del Mundo',300,6),X('card','Suerte'),S('La Ronda',320,6),S('Isabela',360,7),X('tax','Impuesto'),S('Santa Cruz',400,7)];

let rooms={}; try{rooms=JSON.parse(fs.readFileSync('rooms.json'))}catch{}
for(const r of Object.values(rooms)){r.players.forEach(p=>p.on=false);r.seen=Date.now()}
let dirty=false;
setInterval(()=>{if(dirty){dirty=false;fs.writeFile('rooms.json',JSON.stringify(rooms),()=>{})}},3000);

const clean=(s,n)=>String(s||'').replace(/[<>&"']/g,'').trim().slice(0,n);
const log=(r,m)=>{r.log.push(m);r.log=r.log.slice(-30)};
const cur=r=>r.players[r.turn];
function send(r){dirty=true;r.seen=Date.now();
  io.to(r.code).emit('state',{...r,players:r.players.map(({token,...p})=>p),tiles:TILES})}
const fx=(r,d)=>io.to(r.code).emit('fx',d);

function checkEnd(r){
  for(const p of r.players) if(p.alive&&p.money<0){p.alive=false;p.money=0;
    for(const i in r.props) if(r.props[i].o===p.id) delete r.props[i];
    log(r,`💥 ${p.name} quebró`)}
  const a=r.players.filter(p=>p.alive);
  const over=r.cfg.teams?new Set(a.map(p=>p.team)).size<2:a.length<2;
  if(over&&!r.winner){r.winner=r.cfg.teams?'Equipo '+(a[0]?.team+1):a[0]?.name;log(r,`🏆 Gana ${r.winner}`)}
}
function next(r){
  checkEnd(r); if(r.winner) return;
  for(let i=0;i<r.players.length*2;i++){
    r.turn=(r.turn+1)%r.players.length; const p=cur(r);
    if(!p.alive) continue;
    if(p.skip){p.skip=0;log(r,`🚗 ${p.name} sigue en el trancón`);continue}
    break;
  }
  r.phase='roll'; r.since=Date.now();
}
function card(r,p){
  const opts=['gana','pierde','escudo','salida','fiesta'];
  if(r.cfg.weapons) opts.push('bazuca','bazuca');
  const c=opts[crypto.randomInt(opts.length)]; let m;
  if(c==='gana'){p.money+=120;m='vendió encebollados: +$120'}
  if(c==='pierde'){p.money-=80;m='se le dañó el celular: -$80'}
  if(c==='escudo'){p.shield++;m='consiguió un escudo 🛡️'}
  if(c==='salida'){p.pos=0;p.money+=200;m='tomó un taxi a la Salida: +$200'}
  if(c==='bazuca'){p.bazooka++;m='encontró una bazuca 🚀'}
  if(c==='fiesta'){let t=0;r.players.forEach(o=>{if(o!==p&&o.alive){o.money-=20;t+=20}});p.money+=t;m=`cumple años: cobra $${t}`}
  log(r,`🃏 ${p.name} ${m}`); fx(r,{t:'card',text:`${p.name} ${m}`});
}
function roll(r){
  const p=cur(r),d=[crypto.randomInt(1,7),crypto.randomInt(1,7)],s=d[0]+d[1];
  if(p.pos+s>=N){p.money+=200;log(r,`${p.name} pasa por Salida: +$200`)}
  p.pos=(p.pos+s)%N; r.dice=d; r.phase='act';
  const t=TILES[p.pos],o=r.props[p.pos];
  log(r,`🎲 ${p.name}: ${d[0]}+${d[1]} → ${t.n}`); fx(r,{t:'dice',d});
  if(t.k==='tax'){p.money-=100;log(r,`${p.name} paga $100`)}
  if(t.k==='jail'){p.skip=1}
  if(t.k==='card') card(r,p);
  if(t.k==='st'&&o&&o.o!==p.id){
    const w=r.players.find(q=>q.id===o.o);
    if(w&&!(r.cfg.teams&&w.team===p.team)){
      const rent=Math.round(t.p*[.2,.6,1.3,2.2,3.5][o.lvl]);
      p.money-=rent;w.money+=rent;log(r,`💸 ${p.name} paga $${rent} a ${w.name}`)}
  }
  checkEnd(r);
}

io.on('connection',sock=>{
  let r,me;
  sock.on('join',(d={},cb)=>{
    if(typeof cb!=='function') return;
    d=d||{}; let code=clean(d.code,12);
    if(!code){code=crypto.randomBytes(4).toString('hex');
      rooms[code]={code,players:[],cfg:{money:1500,teams:false,weapons:true,wait:30},started:false,turn:0,phase:'roll',props:{},log:[],dice:[1,1]}}
    r=Object.hasOwn(rooms,code)?rooms[code]:null; if(!r) return cb({err:'Esa sala no existe'});
    me=r.players.find(p=>p.token===d.token);
    if(!me){
      if(r.started) return cb({err:'La partida ya empezó'});
      if(r.players.length>=8) return cb({err:'Sala llena (8/8)'});
      const i=r.players.length;
      me={id:crypto.randomUUID(),token:crypto.randomUUID(),name:clean(d.name,14)||'Jugador '+(i+1),avatar:clean(d.avatar,4)||'🦜',
        color:/^#[0-9a-f]{6}$/i.test(d.color)?d.color:'#ffcc33',team:i%2,money:0,pos:0,alive:true,skip:0,shield:0,bazooka:0};
      r.players.push(me); r.host=r.host||me.id; log(r,`${me.name} entró`);
    }
    me.on=true;me.sid=sock.id;sock.join(code);cb({code,token:me.token,id:me.id});send(r);
  });
  sock.on('a',(a)=>{
    if(!r||!me||!a||!r.players.includes(me)) return;
    const host=me.id===r.host;
    if(a.t==='chat'){const m=clean(a.m,120);if(!m||Date.now()-(me.last||0)<500)return;me.last=Date.now();
      log(r,`💬 ${me.avatar} ${me.name}: ${m}`);return send(r)}
    if(!r.started){
      if(a.t==='team') me.team=1-me.team;
      if(a.t==='cfg'&&host) r.cfg={money:Math.min(5000,Math.max(500,+a.money||1500)),teams:!!a.teams,weapons:!!a.weapons,wait:Math.min(120,Math.max(10,+a.wait||30))};
      if(a.t==='kick'&&host&&a.id!==me.id){const k=r.players.find(p=>p.id===a.id);
        if(k){r.players=r.players.filter(p=>p!==k);io.to(k.sid).emit('kicked');io.sockets.sockets.get(k.sid)?.leave(r.code)}}
      if(a.t==='start'&&host&&r.players.length>1){
        if(r.cfg.teams&&new Set(r.players.map(p=>p.team)).size<2) return;
        r.players.forEach(p=>p.money=r.cfg.money);r.started=true;r.since=Date.now();log(r,'¡Arranca Follopoly!')}
      return send(r);
    }
    if(r.winner||cur(r)!==me) return;
    if(a.t==='roll'&&r.phase==='roll') roll(r);
    else if(r.phase==='act'){
      const t=TILES[me.pos],o=r.props[me.pos];
      if(a.t==='buy'&&t.k==='st'&&!o&&me.money>=t.p){me.money-=t.p;r.props[me.pos]={o:me.id,lvl:0};log(r,`🏠 ${me.name} compró ${t.n}`)}
      if(a.t==='build'){const q=r.props[a.i],c=q&&TILES[a.i].p/2;
        if(q&&q.o===me.id&&q.lvl<4&&me.money>=c){me.money-=c;q.lvl++;log(r,`🔨 ${me.name} construyó en ${TILES[a.i].n}`)}}
      if(a.t==='bazooka'&&r.cfg.weapons&&me.bazooka){const q=r.props[a.i],w=q&&r.players.find(p=>p.id===q.o);
        if(w&&w!==me&&!(r.cfg.teams&&w.team===me.team)){me.bazooka--;fx(r,{t:'boom',from:me.pos,to:+a.i});
          if(w.shield){w.shield--;log(r,`🛡️ ${w.name} bloqueó la bazuca`)}
          else{if(q.lvl) q.lvl--; else delete r.props[a.i];log(r,`🚀 ${me.name} atacó ${TILES[a.i].n} de ${w.name}`)}}}
      if(a.t==='end') next(r);
    }
    if(!cur(r).alive) next(r);
    send(r);
  });
  sock.on('disconnect',()=>{if(r&&me&&me.sid===sock.id){me.on=false;send(r)}});
});
// turnos de desconectados y limpieza
setInterval(()=>{for(const r of Object.values(rooms)){
  const online=r.players.some(p=>p.on);
  if(!online){if(Date.now()-(r.seen||0)>36e5*3){delete rooms[r.code];dirty=true}continue}
  if(r.started&&!r.winner&&!cur(r).on&&Date.now()-r.since>r.cfg.wait*1000){
    if(r.phase==='roll') roll(r); next(r); send(r)}
}},2000);
srv.listen(process.env.PORT||3000,()=>console.log('Follopoly en http://localhost:'+(process.env.PORT||3000)));
