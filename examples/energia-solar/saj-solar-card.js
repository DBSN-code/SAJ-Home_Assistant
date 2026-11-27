// The recorder returns timestamps in milliseconds. Group by the installation's
// calendar, even when the companion app is opened in a different time zone.
const labels = ["Dia", "Semana", "Mês", "Acumulado"];
const kwh = new Intl.NumberFormat("pt-BR", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const watts = new Intl.NumberFormat("pt-BR", {maximumFractionDigits: 1});
const dayMs = 86400000;
const pvColors = ["#246b87", "#a65713", "#347955", "#89529c"];
function numeric(value) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return null;
  return Number(value);
}
function calendar(zone) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {timeZone: zone, year:"numeric",
    month:"2-digit", day:"2-digit", hour:"2-digit", hourCycle:"h23"});
  return timestamp => formatter.format(new Date(timestamp)).replace(",", "");
}
function dateKey(ms) { return new Date(ms).toISOString().slice(0,10); }
function shortDate(key) { return key.slice(8,10) + "/" + key.slice(5,7); }
function sampleLabel(iso) {
  return typeof iso === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso)
    ? shortDate(iso) + " · " + iso.slice(11,16) : "Sem leitura disponível";
}
function make(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

class SajSolarCard extends HTMLElement {
  constructor() {
    super();
    this.root = this.attachShadow({mode:"open"});
    this.period = 0;
    this.request = 0;
    this.detailRequest = 0;
  }
  setConfig(config) {
    const devices = config.inverters;
    const isSensor = value => typeof value === "string" && /^sensor\.[a-z0-9_]+$/.test(value);
    if (!isSensor(config.plant_today) || !isSensor(config.plant_total) || !isSensor(config.plant_power))
      throw new Error("Configure os sensores de potência, energia diária e energia total da usina.");
    if (!Array.isArray(devices) || !devices.length)
      throw new Error("Adicione pelo menos um microinversor em inverters.");
    const powers = new Set();
    for (const device of devices) {
      if (!device?.title || !isSensor(device.power) || !isSensor(device.energy) ||
          !Array.isArray(device.panels) || device.panels.length !== 4 ||
          !device.panels.every(isSensor) || new Set(device.panels).size !== 4 || powers.has(device.power))
        throw new Error("Cada M2 precisa de um título, potência, energia diária e quatro sensores distintos em ordem de PV1 a PV4.");
      powers.add(device.power);
    }
    this.cfg = config;
    this.request++;
    this.refs = [];
    this.detailRequest++;
    this.detail = null;
    this.selectedMonth = "";
    this.archive = null;
    this.slotKey = null;
    this.history = null;
    this.build();
    if (this.ha) this.hass = this.ha;
  }
  getCardSize() { return 12; }
  connectedCallback() {
    if (this.ha) this.hass = this.ha;
    this.timer = setInterval(() => { if (this.ha) this.hass = this.ha; }, 60000);
  }
  disconnectedCallback() { clearInterval(this.timer); this.slotKey = null; this.request++; this.detailRequest++; }
  set hass(ha) {
    this.ha = ha;
    if (!this.cfg || !this.isConnected) return;
    const c = this.cfg;
    const ids = [c.plant_today, c.plant_total, c.plant_power,
      ...c.inverters.flatMap(device => [device.power, device.energy, ...device.panels])];
    const refs = ids.map(id => ha.states[id]);
    const local = calendar(ha.config.time_zone);
    const today = local(Date.now()).slice(0,10);
    const changed = refs.some((r,i)=>r !== this.refs[i]) || this.today !== today;
    this.refs = refs;
    this.today = today;
    this.el("#detail-day").max = today;
    this.el("#month").max = today.slice(0,7);
    if (!this.el("#detail-day").value) this.el("#detail-day").value = today;
    if (!this.selectedMonth) this.el("#month").value = today.slice(0,7);
    if (changed) this.renderDevices();
    // Historical hourly data can settle after a sensor change.
    const slot = Math.floor(Date.now()/300000) + ":" + today;
    if (this.slotKey !== slot) {
      this.slotKey = slot;
      this.loadHistory(local);
    } else if (changed && this.history) this.renderChart();
  }
  el(selector) { return this.root.querySelector(selector); }
  build() {
    this.root.innerHTML = `<style>
      :host{display:block;background:#f4f4ee;color:#152f36;font:15px system-ui,sans-serif;min-height:100%}
      *{box-sizing:border-box} main{max-width:1160px;margin:auto;padding:18px 28px 32px}
      h1,h2,h3,p,figure{margin:0}h1{font-size:clamp(32px,4vw,52px);letter-spacing:-.055em;margin-bottom:14px}h2{font-size:22px;letter-spacing:-.04em}h3{font-size:17px}
      .hero{position:relative;isolation:isolate;overflow:hidden;padding:24px 30px;border-radius:20px;background:#163e45;color:#fff}.hero:after{content:"";position:absolute;z-index:-1;right:12%;bottom:-66px;width:180px;height:180px;border-radius:50%;background:repeating-linear-gradient(0deg,#ffc455 0 7px,#edac4f 8px 9px)}
      .hero:before{content:"";position:absolute;z-index:-2;inset:0 0 0 40%;background:repeating-radial-gradient(ellipse at 76% 140%,transparent 0 36px,#9dc3a72a 37px 38px,transparent 39px 59px)}
      .hero strong{font-size:clamp(48px,6vw,72px);line-height:1.05;letter-spacing:-.06em}.hero small{color:#ffce67;font-size:.42em}.hero p{font-size:13px;margin-top:5px}.eyebrow{font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}
      .heading,.row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.heading{margin:20px 0 10px}.devices{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:12px}
      article,.chart{background:#fffefa;border:1px solid #dce1d6;border-radius:18px;padding:18px 22px}article{border-top:4px solid #398774}article.annotated{border-top-color:#cca363}.note{padding:4px 9px;border-radius:20px;color:#71480c;background:#f8e8ca;font-size:12px}
      .muted,footer,figcaption,.axis,summary{font-size:13px;color:#53686a}.muted{margin-top:6px}.panels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px;margin:14px 0}.pv-label{font-size:12px}.panel{display:grid;place-items:center;height:62px;border-radius:5px;background-color:#254f64;background-image:linear-gradient(90deg,transparent calc(100% - 1px),#9cb6b8 1px),linear-gradient(0deg,transparent calc(100% - 1px),#9cb6b8 1px);background-size:20% 25%;margin:4px 0}
      .panel b{background:#163e45;color:white;border-radius:4px;padding:2px 5px;font-size:clamp(14px,2vw,21px)}.estimate{font-size:12px;font-weight:650}.device-energy,.chart strong{font-size:26px}
      details,footer{border-top:1px solid #dde4dc;padding-top:9px;margin-top:10px}footer b{margin-left:.5em}summary,button{cursor:pointer}details p{white-space:pre-line;font-size:13px}
      .tabs{display:flex;background:#e6ebe3;border-radius:10px;padding:4px}button{font:inherit;font-size:13px;font-weight:600;color:#173d42;border:0;background:none;padding:7px 13px;border-radius:7px}button[aria-pressed=true]{color:white;background:#19464a}button:focus-visible,summary:focus-visible{outline:3px solid #b37015}
      .plot{display:flex;align-items:stretch;gap:4px;height:95px;margin-top:14px;border-bottom:1px solid #9db1a9;background:repeating-linear-gradient(to top,transparent 0 29px,#dfe6db 30px 31px)}.col{flex:1;min-width:0;display:flex;align-items:flex-end;justify-content:center;cursor:pointer}.bar{width:100%;border-radius:3px 3px 0 0;background:#428f7d}.missing{height:6px;background:repeating-linear-gradient(135deg,#b4bab5 0 2px,transparent 2px 4px)}
      .axis{display:flex;justify-content:space-between;font-size:11px}.readout{font-size:13px;margin:5px 0;color:#34565b}.chart strong{display:block}.chart figcaption{margin-top:7px}
      .filters{display:flex;align-items:end;gap:12px;flex-wrap:wrap;margin:10px 0}.filters label,.month-filter{display:grid;gap:4px;color:#38545a;font-size:13px}
      input,select{font:inherit;color:#173d42;background:#fffefa;border:1px solid #aebfb8;border-radius:6px;padding:7px}
      .filters button{background:#19464a;color:#fff}.month-filter{justify-content:start;margin-bottom:10px}
      [hidden]{display:none!important}.scroll{max-height:350px;overflow:auto}.scroll table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
      .trend{margin:8px 0 14px}.trend svg{height:112px;width:100%;border-bottom:1px solid #aabbb1;display:block;background:linear-gradient(0deg,transparent 49%,#dce4dc 50%,transparent 51%)}.detail-panels span{padding-left:6px;border-left:3px solid}
      th,td{text-align:right;white-space:nowrap;padding:5px 8px;border-bottom:1px solid #dde4dc}th{position:sticky;top:0;background:#e8eee6}
      td:first-child,th:first-child{text-align:left}.detail-panels{display:flex;gap:12px;flex-wrap:wrap;margin:8px 0}.detail-panels span{font-size:13px}
      @media(max-width:760px){main{padding:15px}.devices{grid-template-columns:1fr}.hero:after{right:-22px;width:125px;height:125px}.hero,.chart,article{padding:16px}.tabs{width:100%}.tabs button{flex:1;padding:8px 4px}.panels{gap:6px}.plot{gap:2px}}
    </style><main><h1>Minha usina solar</h1><section class="hero"><div class="eyebrow">Potência da usina</div><strong><span id="output"></span> <small>W</small></strong></section>
    <div class="heading"><h2>Microinversores</h2><span class="muted" id="inventory"></span></div>
    <section class="devices"></section>
    <div class="heading"><h2>Geração da usina</h2><div class="tabs" role="group" aria-label="Período"></div></div>
    <section class="chart"><label class="month-filter" hidden>Mês de referência<input id="month" type="month"></label><p class="muted" id="range"></p><strong id="total"></strong><figure><div class="plot"></div><div class="axis"></div><p class="readout" aria-live="polite"></p><figcaption></figcaption></figure></section>
    <div class="heading"><h2>Histórico detalhado</h2></div><section class="chart">
    <form class="filters"><label>Data da leitura<input id="detail-day" type="date" required></label><label>Microinversor<select id="device"></select></label><button type="submit">Consultar leituras</button></form>
    <p class="muted" id="detail-status" role="status">Escolha a data e o microinversor.</p>
    <div id="detail-result" hidden><div class="detail-panels"></div><div class="filters"><label>Grandeza por placa<select id="metric"><option>Potência (W)</option><option>Tensão (V)</option><option>Corrente (A)</option></select></label></div>
    <figure class="trend"><figcaption></figcaption><svg viewBox="0 0 600 100" preserveAspectRatio="none" role="img"></svg><div class="axis"></div></figure>
    <div class="scroll" tabindex="0" aria-label="Amostras da SAJ"><table><thead><tr><th>Hora</th><th>Saída (W)</th><th>PV1</th><th>PV2</th><th>PV3</th><th>PV4</th><th>Contador (kWh)</th></tr></thead><tbody></tbody></table></div></div></section></main>`;
    const devices = this.cfg.inverters;
    this.el("#inventory").textContent = devices.length+" × 4 entradas solares";
    this.deviceCards = devices.map(device => {
      const card = make("article");
      card.innerHTML = `<div class="row"><h3></h3><span class="note"></span></div>
        <p class="muted">Potência por entrada e energia estimada na data da leitura</p>
        <div class="panels"></div><p class="muted">Energia do dia</p><strong class="device-energy"></strong>
        <details><summary>Ver tensão e corrente</summary><p></p></details><footer>Última leitura SAJ <b></b></footer>`;
      card.querySelector("h3").textContent = device.title;
      const note=card.querySelector(".note");
      note.textContent=device.note || "";
      note.hidden=!note.textContent;
      card.classList.toggle("annotated",Boolean(note.textContent));
      this.el(".devices").append(card);
      return card;
    });
    labels.forEach((label,i) => {
      const b = make("button",label);
      b.onclick = () => {
        const reload = this.selectedMonth && (this.period === 2 || i === 2);
        this.period=i;
        if (reload) this.refreshPeriod();
        else this.renderChart();
      };
      this.el(".tabs").append(b);
    });
    for (const device of devices) {
      const option=make("option",device.title); option.value=device.power; this.el("#device").append(option);
    }
    this.el("#month").onchange = event => {
      if (!event.target.value || !event.target.validity.valid) return;
      this.selectedMonth = event.target.value === this.today.slice(0,7) ? "" : event.target.value;
      this.refreshPeriod();
    };
    this.el("form").onsubmit = event => { event.preventDefault(); this.loadDetail(); };
    this.el("form").onchange = () => {
      this.detailRequest++; this.detail=null;
      this.el("#detail-result").hidden=true;
      this.el("#detail-status").textContent="Clique em Consultar leituras.";
    };
    this.el("#metric").onchange = () => this.renderSamples();
    this.renderChart();
  }
  refreshPeriod() {
    this.history=null;
    this.error=false;
    this.renderChart();
    this.loadHistory(calendar(this.ha.config.time_zone));
  }
  async loadDetail() {
    const serial=++this.detailRequest;
    const day=this.el("#detail-day").value;
    const entity=this.el("#device").value;
    this.el("#detail-result").hidden=true;
    this.el("#detail-status").textContent="Consultando leituras…";
    try {
      const result = await this.ha.callWS({type:"saj_iop/day_detail",entity_id:entity,day});
      if (serial!==this.detailRequest) return;
      this.detail=result;
      const rows=result.samples;
      if (!rows.length) {
        this.el("#detail-status").textContent="A SAJ não retornou leituras desse inversor nessa data.";
        return;
      }
      const counter=result.energy==null?"indisponível":kwh.format(result.energy)+" kWh";
      this.el("#detail-status").textContent=rows.length+" leituras · "+rows[0].time+" a "+rows.at(-1).time+" · último contador do dia: "+counter;
      this.el(".detail-panels").replaceChildren(...result.estimates.map((v,i)=>{
        const label=make("span","PV"+(i+1)+(v==null?" · sem estimativa":" ≈ "+kwh.format(v.day_kwh)+" kWh"+(v.partial?" (parcial)":"")));
        label.style.borderColor=pvColors[i];return label;
      }));
      this.renderSamples();
      this.el("#detail-result").hidden=false;
    } catch {
      if (serial===this.detailRequest) this.el("#detail-status").textContent="Não foi possível carregar as leituras. Tente novamente.";
    }
  }
  renderSamples() {
    if (!this.detail) return;
    const metric=this.el("#metric").selectedIndex;
    const fmt=metric===0?watts:kwh;
    const format=(value,formatter)=>value==null?"—":formatter.format(value);
    const readings=this.detail.samples;
    const seconds = row => row.time.split(":").reduce((value,n)=>value*60+Number(n),0);
    const first=seconds(readings[0]),last=seconds(readings.at(-1));
    const peak=Math.max(0,...readings.flatMap(row=>row.inputs.map(p=>p[metric]??0)));
    const unit=["W","V","A"][metric];
    const title="Entradas PV1 a PV4 · escala de 0 a "+fmt.format(peak)+" "+unit;
    const svg=this.el(".trend svg");
    svg.setAttribute("aria-label",title);
    svg.replaceChildren(...pvColors.map((color,index)=>{
      const path=document.createElementNS("http://www.w3.org/2000/svg","path");
      const segments=[];
      let previous=null;
      for (const row of readings) {
        const point=row.inputs[index][metric],t=seconds(row);
        if (point==null) { previous=null;continue; }
        const move=previous==null || t-previous>300;
        segments.push((move?"M":"L")+((t-first)*600/Math.max(1,last-first)).toFixed(2)+","+(98-95*point/Math.max(1,peak)).toFixed(2));
        previous=t;
      }
      path.setAttribute("d",segments.join(" "));path.setAttribute("fill","none");
      path.setAttribute("stroke",color);path.setAttribute("stroke-width","2");path.setAttribute("vector-effect","non-scaling-stroke");
      return path;
    }));
    this.el(".trend figcaption").textContent=title;
    this.el(".trend .axis").replaceChildren(make("span",readings[0].time),make("span",readings.at(-1).time));
    this.el("tbody").replaceChildren(...this.detail.samples.map(row=>{
      const tr=make("tr");
      const values=[row.time,format(row.output,watts),...row.inputs.map(pv=>format(pv[metric],fmt)),format(row.energy,kwh)];
      tr.append(...values.map(value=>make("td",value)));return tr;
    }));
  }
  renderDevices() {
    const state = id => this.ha.states[id];
    const energyText = id => {
      const value=numeric(state(id)?.state);
      if (value==null) return "Indisponível";
      return this.ha.formatEntityState(state(id));
    };
    const plantPower=state(this.cfg.plant_power);
    this.el("#output").textContent = numeric(plantPower?.state)==null ? "—" : watts.format(Number(plantPower.state));
    this.el(".hero small").textContent = plantPower?.attributes.unit_of_measurement || "W";
    this.cfg.inverters.forEach((device,index) => {
      const card=this.deviceCards[index];
      card.querySelector("footer b").textContent=sampleLabel(state(device.power)?.attributes.saj_sample_time);
      card.querySelector(".device-energy").textContent=energyText(device.energy);
      const electrical=[];
      const modules=device.panels.map((id,i)=>{
        const entity=state(id);
        const attrs=entity?.attributes || {};
        const value=numeric(entity?.state);
        const tile=make("div");
        const panel=make("div",null,"panel");
        panel.append(make("b",value==null?"—":this.ha.formatEntityState(entity)));
        const day=value==null?null:numeric(attrs.day_kwh);
        const estimate=day==null?"Sem estimativa":"≈ "+kwh.format(day)+" kWh"+(attrs.partial?" (parcial)":"");
        tile.append(make("b","PV"+(i+1),"pv-label"),panel,make("span",estimate,"estimate"));
        const voltage=numeric(attrs.voltage),current=numeric(attrs.current);
        electrical.push("PV"+(i+1)+" · "+(voltage==null?"—":kwh.format(voltage))+" V · "+(current==null?"—":kwh.format(current))+" A");
        return tile;
      });
      card.querySelector(".panels").replaceChildren(...modules);
      card.querySelector("details p").textContent=electrical.join("\n");
    });
  }
  async loadHistory(local) {
    const request = ++this.request;
    const {plant_today,plant_total} = this.cfg;
    const now = Date.now();
    const past = this.period===2 ? this.selectedMonth : "";
    const begin = past ? Date.parse(past+"-01T00:00:00Z")-dayMs : now-34*dayMs;
    const nextMonth = past ? new Date(past+"-01T00:00:00Z") : null;
    if (nextMonth) nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
    const query = (id,period,start,end=now) => this.ha.callWS({
      type:"recorder/statistics_during_period", statistic_ids:[id], types:["state"],
      period, units:{energy:"kWh"}, start_time:new Date(start).toISOString(), end_time:new Date(end).toISOString()
    });
    try {
      const [daily,monthly,archive] = await Promise.all([
        query(plant_today,"hour",begin,nextMonth?nextMonth.getTime()+dayMs:now), query(plant_total,"month",0),
        this.ha.callWS({type:"saj_iop/closings",entity_id:plant_today}).catch(()=>null)
      ]);
      if (this.request !== request) return;
      this.archive=archive;
      this.history = {hours:(daily[plant_today] || []).filter(r=>numeric(r.state)!=null)
        .map(r=>({key:local(r.start),value:Number(r.state)})),
        months:(monthly[plant_total] || []).filter(r=>numeric(r.state)!=null)
        .map(r=>({key:local(r.start).slice(0,7),value:Number(r.state)}))};
      this.error = false;
    } catch {
      if (this.request !== request) return;
      this.history = null;
      this.error = true;
    }
    this.renderChart();
  }
  series() {
    const today = this.today;
    const nowDay = Date.parse(today+"T00:00:00Z");
    const energyKwh = id => {
      const entity=this.ha.states[id];
      const amount=numeric(entity?.state);
      const scale={Wh:0.001,kWh:1,MWh:1000}[entity?.attributes.unit_of_measurement];
      return amount==null || scale==null ? null : amount*scale;
    };
    const liveDay = energyKwh(this.cfg.plant_today);
    const liveTotal = energyKwh(this.cfg.plant_total);
    const localNow = calendar(this.ha.config.time_zone)(Date.now());
    const hours = new Map(this.history.hours.map(r=>[r.key,r.value]));
    const bars = [];
    if (this.period===0) {
      const currentHour=Number(localNow.slice(-2));
      let previous=0;
      for (let i=0;i<=currentHour;i++) {
        const hh = String(i).padStart(2,"0");
        const count = i===currentHour && liveDay!=null ? liveDay : hours.get(today+" "+hh);
        bars.push({label:hh+"h",value:count==null || previous==null || count<previous ? null : count-previous});
        previous=count;
      }
      return {bars,total:liveDay,range:shortDate(today)+" · geração por hora",unit:"Energia gerada por hora"};
    }
    if (this.period===3) {
      const months = new Map(this.history.months.map(r=>[r.key,r.value]));
      if (liveTotal!=null) months.set(today.slice(0,7),liveTotal);
      const first = [...months.keys()].sort()[0];
      if (first) {
        const cursor = new Date(first+"-01T00:00:00Z");
        while (dateKey(cursor).slice(0,7)<=today.slice(0,7)) {
          const key=dateKey(cursor).slice(0,7);
          bars.push({label:key.slice(5)+"/"+key.slice(0,4),value:months.get(key)??null});
          cursor.setUTCMonth(cursor.getUTCMonth()+1);
        }
      }
      return {bars,total:liveTotal,range:"Total produzido pela usina",unit:"Último acumulado registrado em cada mês"};
    }
    const selectedMonth=this.selectedMonth || today.slice(0,7);
    const monthStart=Date.parse(selectedMonth+"-01T00:00:00Z");
    const monthEnd=new Date(monthStart); monthEnd.setUTCMonth(monthEnd.getUTCMonth()+1);
    const end=this.period===2 ? Math.min(nowDay,monthEnd.getTime()-dayMs) : nowDay;
    const start = this.period===1 ? nowDay-((new Date(nowDay).getUTCDay()+6)%7)*dayMs :
      monthStart;
    const days = new Map();
    for (const {key,value} of this.history.hours) {
      const day=key.slice(0,10);
      // A complete past day's closing counter avoids assigning a multi-day gap to one day.
      if (key.endsWith(" 23")) days.set(day,value);
    }
    if (liveDay!=null) days.set(today,liveDay);
    for (let ms=start;ms<=end;ms+=dayMs) {
      const key=dateKey(ms);
      const recovered=numeric(this.archive?.days?.[key]);
      const fromArchive=!days.has(key) && recovered!=null;
      bars.push({label:shortDate(key),value:days.get(key)??recovered,fromArchive,day:key});
    }
    const known=bars.filter(b=>b.value!=null);
    const dailySum=known.length?known.reduce((a,b)=>a+b.value,0):null;
    const official=this.period===2 && this.archive?.month===selectedMonth ? numeric(this.archive.month_kwh) : null;
    const missing=known.length<bars.length;
    const range=shortDate(dateKey(start))+" a "+shortDate(dateKey(end));
    let unit="Energia gerada por dia"+(bars.some(b=>b.fromArchive)?" · inclui fechamentos recuperados da SAJ":"");
    if (official!=null && dailySum!=null && (missing || Math.abs(official-dailySum)>=0.01)) {
      unit+=" · soma das barras: "+kwh.format(dailySum)+" kWh";
    }
    return {bars,total:official??dailySum,
      range:range+(official!=null?" · contador mensal SAJ":missing?" · total parcial":""),unit};

  }
  renderChart() {
    this.el(".month-filter").hidden=this.period!==2;
    this.root.querySelectorAll(".tabs button").forEach((b,i)=>b.setAttribute("aria-pressed",String(i===this.period)));
    this.el(".readout").textContent="";
    const result = this.history ? this.series() : {bars:[],total:null,range:labels[this.period],unit:this.error?"Histórico indisponível. Nova consulta em até cinco minutos.":"Consultando o histórico…"};
    const {bars,total,range,unit} = result;
    this.el("#total").textContent=total==null?"—":kwh.format(total)+" kWh";
    this.el("#range").textContent=range;
    const max = Math.max(1,...bars.map(b=>b.value??0));
    const plot = this.el(".plot");
    plot.replaceChildren(...bars.map(({label,value,fromArchive,day})=>{
      const desc=label+" · "+(value==null?"sem registro":kwh.format(value)+" kWh")+(fromArchive?" · histórico SAJ":"");
      const column=make("div",null,"col");
      column.tabIndex=0;column.title=desc;column.setAttribute("aria-label",desc);
      column.onfocus=()=>{this.el(".readout").textContent=desc;};
      column.onclick=()=>{
        this.el(".readout").textContent=desc;
        if (day) {
          this.el("#detail-day").value=day;
          this.el("form").onchange();
        }
      };
      column.onkeydown=e=>{if(e.key==="Enter" || e.key===" "){e.preventDefault();column.click();}};
      const bar=make("div",null,value==null?"bar missing":"bar");
      if (value!=null) bar.style.height=(value/max*95)+"%";
      column.append(bar);return column;
    }));
    const axis=this.el(".axis");
    axis.replaceChildren(...[...new Set([bars[0],bars[Math.floor(bars.length/2)],bars.at(-1)])]
      .filter(Boolean).map(b=>make("span",b.label)));
    this.el("figcaption").textContent=unit+(bars.some(b=>b.value==null)?" · hachuras indicam ausência de registro":"");
  }
}
if (!customElements.get("saj-solar-card")) customElements.define("saj-solar-card",SajSolarCard);
