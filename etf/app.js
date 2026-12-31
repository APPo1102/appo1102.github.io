/* 手機網頁 app 的畫面。所有數字都由 engine.js 裡的 Python 程式算，這裡只負責輸入、顯示與存檔。

   在 Claude 裡打開時的存檔位置（claude 的 db）：
   - market/prices、market/dividends：行情，由 tools/web_market.py 更新
   - data/users/<id>/settings、baseline：設定、對照基準（只有本人讀得到）
   - data/users/<id>/lists/ledger/<紀錄>：一筆成交或領息一份文件
   在其他網址（例如 GitHub Pages）打開時，全部存在這個瀏覽器的 localStorage，不會送到任何伺服器；行情用頁面旁的 market/*.json。 */
"use strict";
{
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const money = (v) => (Math.round(v) || 0).toLocaleString("en-US");
  const signed = (v) => (v > 0 ? "+" : "") + money(v);
  const wan = (v) => Math.abs(v) >= 1e5 ? `${(v / 1e4).toLocaleString("en-US", { maximumFractionDigits: 1 })} 萬` : `${money(v)} 元`;
  const pct = (v, digits = 1) => v == null ? "—" : `${(v * 100).toFixed(digits)}%`;
  const signedPct = (v) => v == null ? "—" : (v > 0 ? "+" : "") + pct(v);
  const price = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 3 });
  const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
  const ymd = (iso) => iso.replaceAll("-", "/");
  const tone = (v) => v > 0 ? "up" : v < 0 ? "down" : "";
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));

  const FIELDS = [
    ["錢", [["budget", "期初預算（元）"], ["monthly", "每月定期定額（元）"], ["months", "買賣計畫排幾個月"], ["target", "目標月領（元）"],
      ["ratio", "高股息占比（%）", "其餘買市值型"], ["reinvest", "領到的股息自動再買進", "", "check"]]],
    ["已經有的持股", [["holdings", "代號:股數，用逗號隔開", "例如 0056:3000, 00878:2000", "wide"]]],
    ["稅費與補充保費", [["strategy", "補充保費怎麼處理", "", "strategy"], ["bracket", "所得稅級距（%）"], ["discount", "手續費折數", "六折填 0.6"],
      ["income_ratio", "股利所得占比（%）", "配息裡屬於股利的比例"], ["rate", "補充保費費率（%）"], ["threshold", "單筆門檻（元）"]]],
    ["試算與提醒", [["years", "試算幾年"], ["inflation", "每年通膨（%）"], ["remind", "除息前幾天提醒"]]],
  ];
  const SAVED = "etf-income:"; // 同一個網域底下可能還有別的網頁，前面加名字才不會混在一起
  const TABS = ["home", "plan", "future", "ledger", "setup"];

  let options, settings, result = null, market = null, month = null;
  let entries = null, baseline = null, store = null, downloads = null;
  let settingsEdited = false, undo = null;

  /* ---------------------------------------------------------------- 小工具 */
  /* 換內容時保留已展開的段落 */
  function put(id, html) {
    const box = $(id);
    if (box.dataset.html === html) return;
    const open = [...box.querySelectorAll("details[open]")].map((d) => d.dataset.key);
    box.innerHTML = html;
    box.dataset.html = html;
    for (const d of box.querySelectorAll("details")) if (open.includes(d.dataset.key)) d.open = true;
  }
  const line = (left, right, sub = "") => `<li><div class="line"><span>${left}</span><span>${right}</span></div>${sub ? `<p>${sub}</p>` : ""}</li>`;
  const list = (rows) => `<ul class="list">${rows.join("")}</ul>`;
  const bullets = (rows) => rows.length ? `<ul class="plain">${rows.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : "";
  const facts = (rows) => `<dl class="facts">${rows.map(([k, v, sub]) => `<div><dt>${k}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ""}</dd></div>`).join("")}</dl>`;
  const fold = (key, title, body) => `<details data-key="${key}"><summary>${title}</summary><div>${body}</div></details>`;
  const estimated = (yes) => yes ? '<span class="tag">推估</span>' : '<span class="tag">已公告</span>';
  const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="r"' : ""}>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const etf = (row) => `<b>${esc(row.code)}</b> ${esc(row.name)}`;

  function bars(id, months, target, chosen) {
    const top = Math.max(target || 0, ...months.map((m) => m.net), 1);
    return `<div class="bars" id="${id}" role="group" aria-label="各月領息">${months.map((m, i) => `<button type="button" data-month="${i}" aria-pressed="${i === chosen}" aria-label="${esc(m.label)} ${money(m.net)} 元"><span class="track"><i style="height:${Math.max(m.net, 0) / top * 100}%"></i></span>${parseInt(m.label, 10)}</button>`).join("")}</div>`;
  }

  function problem(text) {
    $("problem").textContent = text || "";
    $("problem").hidden = !text;
  }

  let toastTimer;
  function toast(text, action = null) {
    undo = action;
    $("toast-text").textContent = text;
    $("toast-undo").hidden = !action;
    $("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, action ? 8000 : 4000);
  }

  /* ---------------------------------------------------------------- 計算 */
  let timer;
  function refresh(delay = 60) {
    clearTimeout(timer);
    timer = setTimeout(compute, delay);
  }
  function compute() {
    if (!Engine.ready() || !market || !settings) return;
    const out = Engine.call("compute", { settings, market, entries: entries ?? [], baseline, today: today() });
    if (out.error) return problem(out.error);
    problem("");
    result = out;
    draw();
  }

  /* ---------------------------------------------------------------- 總覽 */
  /* 漲跌同步的提醒：有同步的用醒目的樣式，只有「沒有比對」就用一般說明 */
  function overlapBox() {
    const { lines, alert } = result.overlap;
    return lines.length ? `<div class="${alert ? "alert" : "note"}">${lines.map((t) => `<p>${esc(t)}</p>`).join("")}</div>` : "";
  }

  function drawHome() {
    const p = result.plan, chosen = month ?? p.peak.month - 1, m = p.months[chosen];
    const gap = p.target ? p.target.monthly - p.monthly : 0;
    const need = !p.target ? "" : gap <= 0 ? `達到目標 ${money(p.target.monthly)} 元`
      : p.target.budget ? `離目標還差 ${money(gap)} 元；一次投入約 ${wan(p.target.budget)}可達標` : `離目標還差 ${money(gap)} 元；照目前設定加錢也到不了`;
    put("home-main", `
      ${result.reminders.banner ? `<p class="alert">${esc(result.reminders.banner)}</p>` : ""}
      ${(result.ledger?.splits ?? []).map((s) => `<p class="alert">${esc(s.text)} 請到「紀錄」頁補上。</p>`).join("")}
      <h2>照計畫買齊後，每月平均實領</h2>
      <p class="big num">${money(p.monthly)}<small>元</small></p>
      <p>${need}</p>
      ${bars("home-bars", p.months, 0, chosen)}
      <div class="pick"><b>${esc(m.label)}實領 ${money(m.net)} 元</b>${m.premium >= 1 ? `，已扣補充保費 ${money(m.premium)} 元` : ""}
        <br>${m.items.length ? m.items.map(([c, g]) => `${esc(c)} ${money(g)}`).join("、") : "這個月沒有股息入帳"}</div>
      ${facts([
        ["一年實領", `${wan(p.net)}`, `淨殖利率 ${pct(p.yield)}`],
        ["第一年實際領到", `${wan(p.first_year)}`, "剛買進，前幾期領不到"],
        ["補充保費", `${money(p.premium)} 元`, p.premium < 1 ? "照計畫不會被扣" : "一年合計"],
        ["扣所得稅後每月", `${money(p.after_tax)} 元`, esc(p.tax_method)],
        ["投入總額", wan(p.total_budget), `高股息 ${pct(p.high, 0)}、市值型 ${pct(p.market_cap, 0)}`],
        ["剩餘現金", `${money(p.cash)} 元`],
      ])}
      ${overlapBox()}
      ${bullets(p.notes)}`);

    const r = result.reminders;
    put("home-remind", `<h2>接下來的除息日</h2>
      ${r.official ? '<p class="note">標「推估」的還沒公告，日期照歷年同期推算，實際可能差一週以上；公告後才會變成確定的日期。</p>'
        : '<p class="alert">這次沒有抓到證交所的除息公告，沒標「已公告」的日期都是推估，買進前請先到證交所或投信網站確認。</p>'}
      ${r.rows.length ? list(r.rows.map((x) => line(`${etf(x)} ${estimated(!x.confirmed)} ${x.soon ? '<span class="tag hot">快到了</span>' : ""}`,
        `${x.confirmed ? "" : "約 "}${md(x.ex)} <small>${x.days > 0 ? `${x.days} 天後` : "今天"}</small>`,
        `${x.confirmed ? `最晚 ${md(x.last)} 買進才領得到` : `最晚約 ${md(x.last)} 買進（日期還沒公告）`}。每股約 ${price(x.amount)} 元，${x.actual ? "手上" : "計畫"} ${money(x.shares)} 股約領 ${money(x.income)} 元${x.pay ? `，${md(x.pay)} 入帳` : ""}（${esc(x.status)}）`))) : "<p>還沒有持股或計畫。</p>"}
      ${r.waiting.length ? `<h3>已除息、等入帳</h3>${list(r.waiting.map((x) => line(etf(x), `${money(x.income)} 元`, `${md(x.pay)} 入帳`)))}` : ""}
      <div class="row"><button type="button" id="ics">存成行事曆檔</button></div>`);
  }

  /* ---------------------------------------------------------------- 計畫 */
  function drawPlan() {
    const p = result.plan, days = Object.groupBy ? Object.groupBy(p.trades, (t) => t.timing)
      : p.trades.reduce((all, t) => ((all[t.timing] ??= []).push(t), all), {});
    const trades = Object.entries(days);
    const block = ([when, rows]) => `<h3>${esc(ymd(when))}</h3>${list(rows.map((t) => line(
      `<span class="tag ${t.action.startsWith("買") ? "hot" : ""}">${esc(t.action)}</span> ${etf(t)}`, `${money(t.shares)} 股`,
      `約 ${price(t.price)} 元，共 ${money(t.amount)} 元，手續費與稅 ${money(t.cost)} 元。${esc(t.reason)}`)))}`;
    const over = p.advices.filter((a) => a.status !== "safe"), rot = result.rotation;
    put("plan-main", `<h2>買賣計畫</h2>
      ${trades.length ? trades.slice(0, 2).map(block).join("") : "<p>目前的設定不需要買賣。</p>"}
      ${trades.length > 2 ? fold("trades", `後面 ${trades.length - 2} 個日期`, trades.slice(2).map(block).join("")) : ""}
      <h2>買齊後的持股</h2>
      ${list(p.holdings.map((h) => line(etf(h), `${money(h.shares)} 股`,
        `${esc(h.kind)}、${esc(h.freq)}，${price(h.price)} 元（${esc(h.price_source)}），市值 ${wan(h.value)}，占 ${pct(h.weight, 0)}<br>年股息 ${money(h.gross)} 元，殖利率 ${pct(h.yield)}；配息依據：${esc(h.source)}${h.error == null ? "" : `，過去預估平均誤差 ${pct(h.error, 0)}`}<span class="meter" style="display:block"><i style="width:${h.weight * 100}%"></i></span>`)))}
      <h2>補充保費</h2>
      <p>${p.premium < 1 ? "照這份計畫，每一筆配息都不會被扣補充保費。" : `一年仍會被扣約 ${money(p.premium)} 元。`}單筆達 ${money(p.rule.threshold)} 元，整筆扣 ${pct(p.rule.rate, 2)}。目前做法：${esc(p.strategy)}。</p>
      ${p.strategies.length ? table(["做法", "年實領", "保費"], p.strategies.map((s) => [`${s.used ? "<b>採用</b> " : ""}${esc(s.label)}`, money(s.net), money(s.premium)])) : ""}
      ${over.length ? list(over.map((a) => line(etf(a), `單筆 ${money(a.payment)} 元`, esc(a.text)))) : ""}
      <h2>細節</h2>
      ${fold("safe", "每檔還能再買多少", list(p.advices.map((a) => line(etf(a), `單筆約 ${money(a.payment)}`, esc(a.text)))))}
      ${fold("season", "未來一年每期配息", table(["除息日", "每股", "預計領"], p.season.map((s) => [`${ymd(s.when)}<br>${etf(s)} ${estimated(!s.confirmed)}`, `${price(s.amount)}<br>${pct(s.yield, 2)}`, money(s.income)])))}
      ${fold("timeline", "逐月領息與投入", table(["月份", "實領", "買進", "市值"], p.timeline.map((t) => [esc(t.when.replace("-", "/")), money(t.net), money(t.bought), wan(t.value)])))}
      ${fold("rotation", "賣掉換股賺股息划算嗎", `<p>${esc(rot.verdict)}</p>
        ${rot.backtest ? table(["年度", "持有", "輪動"], rot.backtest.yearly.map(([y, a, b]) => [y, signedPct(a), signedPct(b)])) : ""}
        <h3>未來一年照預估試算</h3>${table(["", "持有", "輪動"], rot.forecast.map(([k, a, b]) => [esc(k), money(a), money(b)]))}
        <h3>輪動時程</h3>${rot.steps.length ? list(rot.steps.map((s) => line(`${ymd(s.when)} ${etf(s)}`, `${money(s.income)} 元`, `${s.from ? `賣 ${esc(s.from)} 換過來，` : ""}${money(s.shares)} 股，單期殖利率 ${pct(s.yield, 2)}`))) : "<p>沒有可輪動的除息日。</p>"}`)}
      ${fold("tips", "避開補充保費的方法", bullets(p.tips))}`);
  }

  /* ---------------------------------------------------------------- 試算 */
  function drawFuture() {
    const f = result.projection, last = f.scenarios[0].rows.length, final = (s) => s.rows.at(-1);
    const top = Math.max(...f.scenarios.map((s) => final(s).total));
    put("future-main", `<h2>${last} 年後可能有多少</h2>
      ${list(f.scenarios.map((s) => line(`<b>${esc(s.name)}</b>`, `<b>${wan(final(s).total)}</b>`,
        `${esc(s.description)}。購買力約等於今天的 ${wan(final(s).real_total)}，那時月領約值今天的 ${money(final(s).real_month)} 元<span class="meter" style="display:block"><i style="width:${final(s).total / top * 100}%"></i></span>`)))}
      <p class="note">累計投入 ${wan(final(f.scenarios[0]).contributed)}。過去年化價格 ${signedPct(f.price)}、含息 ${signedPct(f.total)}。試算用過去平均配息率 ${pct(f.past)}，不是目前的 ${pct(f.yield)}。${f.reinvest ? "股息再投入。" : "股息領出來，算在總額裡。"}</p>
      <h2>通膨</h2>${bullets(f.lines)}
      ${f.scenarios.map((s, i) => fold(`scene${i}`, `${esc(s.name)}逐年`, table(["年", "投入", "總額", "當年股息"], s.rows.map((r) => [r.pick ? `<b>${r.year}</b>` : r.year, wan(r.contributed), wan(r.total), money(r.dividends)])))).join("")}
      <h2>遇到大跌會少多少</h2>
      ${list(result.risk.rows.map((r) => line(`${esc(r.name)}<br><small>${esc(r.period)}</small>`, `<b class="down">${signedPct(r.pct)}</b><br>${wan(r.loss)}`, r.proxied.length ? `${esc(r.proxied.join("、"))} 當時還沒上市，用同類型估` : "")))}
      ${bullets(result.risk.lines)}
      <h2>看這些數字前先知道</h2>${bullets(f.notes)}`);
  }

  /* ---------------------------------------------------------------- 紀錄 */
  const KIND = { buy: "買進", sell: "賣出", dividend: "領息", split: "分割" };
  let shownEntries = 30;
  function drawLedger() {
    $("entry-save").disabled = $("csv-pick").disabled = entries === null;
    $("csv-export").disabled = !entries?.length;
    if (entries === null || !result) return;
    if (result.ledger_error) {
      put("ledger-top", `<p class="problem">${esc(result.ledger_error)}</p><p>刪掉或補上有問題的那一筆就會恢復。</p>`);
    }
    const L = result.ledger;
    if (L && entries.length) {
      put("ledger-top", `<h2>目前總損益</h2>
        <p class="big num ${tone(L.total)}">${signed(L.total)}<small>元</small></p>
        <p>已實現、未實現和領到的股息合計${L.rate == null ? "" : `，年化報酬 ${signedPct(L.rate)}`}</p>
        ${facts([["市值", wan(L.value), `成本 ${wan(L.cost)}`], ["未實現損益", `<span class="${tone(L.unrealized)}">${signed(L.unrealized)}</span>`],
          ["今年已領股息", `${money(L.year)} 元`, `累計 ${money(L.dividends)} 元`], ["已實現損益", `<span class="${tone(L.realized)}">${signed(L.realized)}</span>`]])}
        ${bullets(L.notes)}`);
      put("ledger-split", L.splits.map((s, i) => `<div class="alert"><p>${esc(s.text)}</p><div class="row"><button type="button" data-split="${i}">補上分割紀錄</button></div></div>`).join(""));
    } else if (!result.ledger_error) {
      put("ledger-split", "");
      put("ledger-top", "<h2>從第一筆成交開始記</h2><p>記下買進後，這裡會算損益、已領股息和年化報酬，除息提醒也會改用你手上的股數。</p>");
    }
    const sorted = [...entries].sort((a, b) => b.day.localeCompare(a.day)), more = sorted.length - shownEntries;
    put("ledger-main", !entries.length ? "" : `
      ${L ? `
      ${L.missing.length ? `<h2>可能漏記的股息</h2>${list(L.missing.map((m, i) => `<li><div class="line"><span>${etf(m)}</span><button type="button" class="small" data-record="${i}">記入 ${money(m.net)}</button></div><p>${ymd(m.ex)} 除息，${m.estimated ? "估" : ""}${ymd(m.pay)} 入帳，${money(m.shares)} 股、每股 ${price(m.per)} 元</p></li>`))}
        ${L.missing.length > 1 ? '<div class="row"><button type="button" data-record="all">全部記入</button></div>' : ""}` : ""}
      <h2>持股</h2>
      ${L.positions.length ? list(L.positions.map((h) => line(etf(h), `<b class="${tone(h.gain)}">${signed(h.gain)}</b>`,
        `${money(h.shares)} 股，均價 ${h.average.toFixed(2)}，現價 ${price(h.price)}，市值 ${wan(h.value)}（${signedPct(h.pct)}）<br>已領股息 ${money(h.dividends)} 元，近一年成本殖利率 ${pct(h.yield)}`))) : "<p>目前沒有持股。</p>"}
      ${L.holdings ? '<div class="row"><button type="button" id="use-holdings">用這些持股排計畫</button></div>' : ""}
      <h2>近 12 個月領到的股息</h2>${bars("ledger-bars", L.months, 0, -1)}
      <h2>計畫與實際</h2>
      ${L.gap ? `<p>${ymd(L.gap.saved)} 存的計畫，到今天應該領 ${money(L.gap.planned)} 元，實際領了 ${money(L.gap.actual)} 元。</p>${table(["", "計畫股數", "實際股數"], L.gap.rows.map((r) => [etf(r), money(r.planned), money(r.actual)]))}` : "<p>把目前的計畫存起來，之後就能對照有沒有照做、股息有沒有領到。</p>"}
      <div class="row"><button type="button" id="save-baseline">${L.gap ? "改用現在的計畫對照" : "存下現在的計畫"}</button></div>` : ""}
      <h2>所有紀錄</h2>
      ${list(sorted.slice(0, shownEntries).map((e) => `<li><div class="line"><span>${ymd(e.day)} ${esc(KIND[e.kind] ?? e.kind)} <b>${esc(e.code)}</b></span><button type="button" class="small" data-remove="${esc(e.id)}" aria-label="刪除 ${esc(e.day)} ${esc(e.code)}">刪除</button></div><p>${e.kind === "split" ? `1 股變 ${price(e.price)} 股` : `${money(e.shares)} 股 × ${price(e.price)} 元`}${e.fee ? `，手續費 ${money(e.fee)}` : ""}${e.tax ? `，${e.kind === "dividend" ? "補充保費" : "稅"} ${money(e.tax)}` : ""}${e.note ? `<br>${esc(e.note)}` : ""}</p></li>`))}
      ${more > 0 ? `<div class="row"><button type="button" id="more-entries">再看 ${Math.min(more, 50)} 筆</button></div>` : ""}`);
  }

  function drawOverlap() {
    const html = overlapBox();
    put("setup-overlap", html);
    put("custom-overlap", Object.keys(settings.custom).length ? html : "");
  }

  function draw() {
    $("stamp").textContent = `${ymd(result.market_day)} 收盤價`;
    if (result) { drawHome(); drawPlan(); drawFuture(); drawOverlap(); }
    drawLedger();
  }

  /* ---------------------------------------------------------------- 設定 */
  function buildSetup() {
    $("setup-fields").innerHTML = FIELDS.map(([title, rows]) => `<h2>${title}</h2><div class="fields">${rows.map(([key, label, hint = "", kind = ""]) =>
      kind === "check" ? `<label class="tick wide"><input type="checkbox" id="set-${key}" data-key="${key}"><span>${label}</span></label>`
      : kind === "strategy" ? `<label class="wide">${label}<select id="set-${key}" data-key="${key}">${Object.entries(options.strategies).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join("")}</select></label>`
      : `<label class="${kind}">${label}<input id="set-${key}" data-key="${key}" ${kind ? "" : 'inputmode="decimal"'} autocomplete="off" placeholder="${hint}"></label>`).join("")}</div>`).join("");
    const kinds = { high_dividend: "高股息", market_cap: "市值型" };
    $("setup-codes").innerHTML = Object.entries(kinds).map(([kind, label]) => `<h3>${label}</h3>${options.catalog.filter((c) => c.kind === kind).map((c) =>
      `<label class="tick"><input type="checkbox" id="code-${esc(c.code)}" data-code="${esc(c.code)}"><span>${etf(c)}</span><span>${esc(c.freq)}</span></label>`).join("")}`).join("");
  }
  const quoteName = (code) => options.catalog.find((c) => c.code === code)?.name ?? market?.quotes?.[code]?.[1] ?? "";

  /* 把設定填回表單；正在輸入的欄位不動 */
  function fillSetup() {
    for (const input of document.querySelectorAll("[data-key]")) {
      if (input === document.activeElement) continue;
      if (input.type === "checkbox") input.checked = !!settings[input.dataset.key];
      else input.value = settings[input.dataset.key] ?? "";
    }
    for (const box of document.querySelectorAll("[data-code]")) box.checked = settings.codes.includes(box.dataset.code);
    drawCustom();
  }
  function drawCustom() {
    const kinds = { high_dividend: "高股息", market_cap: "市值型", other: "只計入" };
    put("custom-list", Object.entries(settings.custom).map(([code, kind]) => `<div class="tick"><span><b>${esc(code)}</b> ${esc(quoteName(code))}（${kinds[kind] ?? ""}）</span><span><button type="button" class="small" data-drop="${esc(code)}">移除</button></span></div>`).join(""));
    if ($("tuning-rows").contains(document.activeElement)) return;
    put("tuning-rows", [...new Set([...settings.codes, ...Object.keys(settings.custom)])].map((code) => `<div class="tune"><span><b>${esc(code)}</b><br>${esc(quoteName(code))}</span>
      <label>每次配息<input id="override-${esc(code)}" data-tune="overrides" data-for="${esc(code)}" inputmode="decimal" autocomplete="off"></label>
      <label>股利占比 %<input id="ratio-${esc(code)}" data-tune="ratios" data-for="${esc(code)}" inputmode="decimal" autocomplete="off"></label></div>`).join(""));
    for (const input of document.querySelectorAll("[data-tune]")) input.value = settings[input.dataset.tune][input.dataset.for] ?? "";
  }

  let saving = Promise.resolve(), saveTimer;
  function settingsChanged() {
    settingsEdited = true;
    refresh(250);
    try { localStorage.setItem(SAVED + "settings", JSON.stringify(settings)); } catch { /* 無痕模式存不了，沒關係 */ }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 800);
  }
  function saveSettings() {
    if (!store) return;
    const copy = structuredClone(settings);
    saving = saving.then(() => store.settings.set({ value: copy })).then(
      () => { settingsEdited = false; $("setup-saved").textContent = self.claude?.use ? "設定已存到你的帳號。" : "設定已存在這個瀏覽器。"; },
      () => { $("setup-saved").textContent = "設定暫時存不進帳號，只留在這支手機。"; });
  }
  function adopt(saved) {
    settings = { ...structuredClone(options.defaults), ...saved };
    fillSetup();
    refresh();
  }

  $("setup-form").addEventListener("submit", (e) => e.preventDefault());
  $("setup-form").addEventListener("input", ({ target }) => {
    const { key, code, tune } = target.dataset;
    if (key) settings[key] = target.type === "checkbox" ? target.checked : target.value;
    else if (code) settings.codes = target.checked ? [...settings.codes, code] : settings.codes.filter((c) => c !== code);
    else if (tune) {
      const value = Number(target.value), ok = target.value.trim() !== "" && value >= 0 && (tune === "overrides" ? value < 1000 : value <= 100);
      target.setAttribute("aria-invalid", String(target.value.trim() !== "" && !ok));
      if (ok) settings[tune][target.dataset.for] = value;
      else delete settings[tune][target.dataset.for];
    } else return;
    if (code) drawCustom();
    settingsChanged();
  });
  $("setup-form").addEventListener("click", ({ target }) => {
    const code = target.dataset.drop;
    if (!code) return;
    delete settings.custom[code];
    settings.codes = settings.codes.filter((c) => c !== code);
    drawCustom();
    settingsChanged();
  });
  $("custom-add").addEventListener("click", () => {
    const code = $("custom-code").value.trim().toUpperCase(), say = (text) => { $("custom-message").textContent = text; };
    if (!code) return say("請填代號。");
    if (options.catalog.some((c) => c.code === code)) return say(`${code} 已經在上面的清單裡，直接勾選就好。`);
    if (!market?.quotes?.[code]) return say(`查不到 ${code} 的股價，請確認代號。`);
    settings.custom[code] = $("custom-kind").value;
    settings.codes = settings.codes.filter((c) => c !== code);
    if (settings.custom[code] !== "other") settings.codes.push(code);
    $("custom-code").value = "";
    say(settings.custom[code] === "other" ? `已加入 ${code}。記得在「已經有的持股」填股數。` : `已加入 ${code}。`);
    drawCustom();
    settingsChanged();
  });
  $("setup-reset").addEventListener("click", () => {
    const before = settings;
    adopt({});
    settingsChanged();
    toast("設定改回預設值了", () => { adopt(before); settingsChanged(); });
  });

  /* ---------------------------------------------------------------- 記帳 */
  const FORM = ["day", "code", "shares", "price", "fee", "tax", "note"];
  const kind = () => document.querySelector("[name=kind]:checked").value;
  function relabel() {
    const k = kind(), text = (id, value) => { $(id).firstElementChild.textContent = value; };
    text("label-price", { dividend: "每股配息", split: "1 股變幾股" }[k] ?? "成交價");
    text("label-tax", k === "dividend" ? "補充保費" : "證交稅");
    $("label-shares").hidden = k === "split";
    $("label-fee").hidden = k === "split" || k === "dividend";
    $("label-tax").hidden = k === "split" || k === "buy";
  }
  function readForm() {
    const form = { kind: kind() };
    for (const key of FORM) form[key] = $(`entry-${key}`).closest("label").hidden ? "" : $(`entry-${key}`).value;
    return form;
  }
  function clearForm() {
    for (const key of FORM) if (key !== "day") $(`entry-${key}`).value = "";
    $("entry-day").value = today();
    dayEdited = false;
  }
  let dayEdited = false;
  $("entry-day").addEventListener("input", () => { dayEdited = true; });
  for (const radio of document.querySelectorAll("[name=kind]")) radio.addEventListener("change", relabel);

  /* 一次最多同時存 4 筆；回傳沒存成功的筆數 */
  async function saveEntries(rows) {
    const queue = [...rows];
    let failed = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let row; (row = queue.shift());) {
        const write = () => store.ledger.doc(row.id).set(row);
        try { await write(); } catch {
          await wait(1500 + Math.random() * 1000);
          try { await write(); } catch { failed++; }
        }
      }
    }));
    return failed;
  }
  const act = (action, extra) => Engine.call(action, { entries: entries ?? [], settings, today: today(), ...extra });

  $("entry-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const say = (text) => { $("entry-message").textContent = text; };
    if (!Engine.ready() || !store || entries === null) return say("紀錄還沒讀完，請稍等一下再存。");
    if (!dayEdited && !$("entry-day").value) $("entry-day").value = today();
    const out = act("add_entry", { form: readForm() });
    if (out.error) return say(out.error);
    $("entry-save").disabled = true;
    say("儲存中");
    const failed = await saveEntries(out.add), [saved] = out.add;
    $("entry-save").disabled = false;
    if (failed) return say("沒有存成功，內容還在表單裡，請再按一次。");
    say(`已存：${KIND[saved.kind]} ${saved.code}${saved.fee || saved.tax ? `，手續費 ${money(saved.fee)}、稅或保費 ${money(saved.tax)}` : ""}`);
    clearForm();
  });

  $("view-ledger").addEventListener("click", async ({ target }) => {
    const { record, remove, split } = target.dataset;
    if (split !== undefined) {
      const row = result.ledger.splits[+split];
      target.disabled = true;
      const failed = await saveEntries([row.entry]);
      target.disabled = false;
      return toast(failed ? "沒有存成功，請再按一次" : `已補上 ${row.code} 的分割紀錄`);
    }
    if (record !== undefined) {
      const all = result.ledger.missing, rows = record === "all" ? all : [all[+record]];
      target.disabled = true;
      const failed = await saveEntries(rows.map((m) => m.entry));
      target.disabled = false;
      toast(failed ? `有 ${failed} 筆沒存成功，請再按一次` : `已記入 ${rows.length} 筆股息`);
    } else if (remove) {
      const out = act("remove_entry", { id: remove }), old = entries.find((x) => x.id === remove);
      if (out.error) return toast(out.error);
      try { await store.ledger.doc(remove).delete(); } catch { return toast("刪除沒有成功，請再試一次"); }
      toast(`已刪除 ${md(old.day)} ${KIND[old.kind]} ${old.code}`, async () => { if (await saveEntries([old])) toast("復原沒有成功"); });
    } else if (target.id === "more-entries") {
      shownEntries += 50;
      drawLedger();
    } else if (target.id === "use-holdings") {
      settings.holdings = result.ledger.holdings;
      fillSetup();
      settingsChanged();
      toast("計畫改用你手上的持股了");
    } else if (target.id === "save-baseline") {
      try { await store.baseline.set({ value: result.baseline }); toast("已存下現在的計畫"); } catch { toast("沒有存成功，請再試一次"); }
    } else if (target.id === "csv-pick") $("csv-file").click();
    else if (target.id === "csv-export") {
      const out = act("export_csv");
      if (out.error) return toast(out.error);
      saveFile(`ETF紀錄_${today()}.csv`, out.text);
    }
  });
  $("csv-file").addEventListener("change", async ({ target }) => {
    const file = target.files[0];
    target.value = "";
    if (!file) return;
    const bytes = await file.arrayBuffer();
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("big5").decode(bytes); }
    const out = act("import_csv", { text });
    if (out.error) return toast(out.error);
    toast(`匯入 ${out.add.length} 筆中`);
    const failed = await saveEntries(out.add);
    toast(failed ? `有 ${failed} 筆沒存成功，再匯入一次會補上` : `匯入 ${out.add.length} 筆${out.skipped ? `，略過重複的 ${out.skipped} 筆` : ""}`);
  });

  async function saveFile(filename, data) {
    if (!self.claude?.use) {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([data], { type: filename.endsWith(".ics") ? "text/calendar" : "text/csv" }));
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      return;
    }
    if (!downloads) return toast("這個環境不能存檔案，請用手機瀏覽器或電腦打開這一頁");
    try { await downloads.save({ filename, data }); } catch { toast("沒有存檔"); }
  }

  /* ---------------------------------------------------------------- 其他互動 */
  $("toast-undo").addEventListener("click", () => { $("toast").hidden = true; undo?.(); });
  $("view-home").addEventListener("click", ({ target }) => {
    const bar = target.closest("[data-month]");
    if (bar) {
      month = +bar.dataset.month;
      drawHome();
      $("home-bars").children[month].focus();
    } else if (target.id === "ics") saveFile("除息提醒.ics", result.ics);
  });
  $("ledger-main").addEventListener("click", ({ target }) => {
    const bar = target.closest("[data-month]");
    if (bar) { const m = result.ledger.months[+bar.dataset.month]; toast(`${m.label}領到 ${money(m.net)} 元`); }
  });
  function show(tab) {
    for (const t of TABS) $(`view-${t}`).hidden = t !== tab;
    for (const a of document.querySelectorAll("nav a")) {
      if (a.hash === `#${tab}`) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
    scrollTo(0, 0);
  }
  function route() {
    const name = location.hash.slice(1);
    show(TABS.includes(name) ? name : "home");
  }
  addEventListener("hashchange", route);
  /* 直接切頁，不等網址變化（Claude app 裡的 # 連結不一定會觸發 hashchange） */
  document.querySelector("nav").addEventListener("click", (e) => {
    const link = e.target.closest("a");
    if (!link) return;
    e.preventDefault();
    show(link.hash.slice(1));
    try { history.replaceState(null, "", link.hash); } catch { /* 不能改網址就算了 */ }
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { if (!dayEdited) $("entry-day").value = today(); refresh(); } });

  /* ---------------------------------------------------------------- 資料來源 */
  const parts = { prices: null, dividends: null };
  function useMarket(name, data) {
    if (!data?.day || data.day < (parts[name]?.day ?? "")) return; // 內附的比較新就用內附的
    parts[name] = data;
    if (!parts.prices || !parts.dividends) return;
    market = { ...parts.dividends, ...parts.prices };
    $("codes").innerHTML = Object.entries(market.quotes).map(([c, q]) => `<option value="${esc(c)}">${esc(q[1])}</option>`).join("");
    if (options) fillSetup();
    refresh();
  }

  async function connect() {
    if (!self.claude?.use) return connectBrowser();
    const [db, user] = await Promise.all([claude.use("db"), claude.use("user")]);
    claude.use("downloads").then((d) => { downloads = d; });
    if (!db) return offline();
    for (const name of ["prices", "dividends"]) db.doc(`market/${name}`).onSnapshot((s) => { if (s.exists) useMarket(name, s.data()); }, () => {});
    const id = await user?.id();
    if (!id) return offline();
    const mine = db.collection(`data/users/${id}`);
    const late = setTimeout(() => { $("ledger-state").textContent = "還連不上你的紀錄，會繼續試。請確認網路。"; }, 10000);
    let ledgerSeen = false;
    db.collection(`data/users/${id}/lists/ledger`).onSnapshot((s) => {
      if (s.metadata.fromCache && !ledgerSeen) return; // 還沒確認前，空的不代表真的沒有紀錄
      ledgerSeen = true;
      clearTimeout(late);
      $("ledger-state").textContent = "";
      entries = s.docs.map((d) => d.data());
      drawLedger();
      refresh();
    }, () => {
      clearTimeout(late);
      $("ledger-state").textContent = "紀錄讀不到了，請重新整理。";
    });
    mine.doc("baseline").onSnapshot((s) => { if (!s.metadata.fromCache) { baseline = s.data()?.value ?? null; refresh(); } }, () => {});
    mine.doc("settings").onSnapshot((s) => {
      if (s.metadata.fromCache || s.metadata.hasPendingWrites || settingsEdited) return;
      const saved = s.data()?.value;
      if (saved && JSON.stringify(saved) !== JSON.stringify(settings)) adopt(structuredClone(saved));
    }, () => {});
    store = { settings: mine.doc("settings"), baseline: mine.doc("baseline"), ledger: db.collection(`data/users/${id}/lists/ledger`) };
    if (settingsEdited) saveSettings();
  }
  /* 不在 Claude 裡：紀錄存在這個瀏覽器。每次寫入前都重讀一次，開兩個分頁才不會互相蓋掉。 */
  function connectBrowser() {
    const read = (name) => JSON.parse(localStorage.getItem(SAVED + name));
    const write = (name, value) => localStorage.setItem(SAVED + name, JSON.stringify(value));
    const load = () => {
      try {
        const rows = read("ledger") ?? [];
        if (!Array.isArray(rows)) throw new TypeError("不是清單");
        entries = rows;
        baseline = read("baseline");
        $("ledger-state").textContent = "";
      } catch {
        entries = null;
        $("ledger-state").textContent = "這個瀏覽器不能存資料，或存的紀錄讀不出來，所以不能記帳。計畫與試算照常可用。";
      }
      drawLedger();
      refresh();
    };
    const change = (edit) => { write("ledger", edit(read("ledger") ?? [])); load(); };
    store = {
      settings: { set: async ({ value }) => write("settings", value) },
      baseline: { set: async ({ value }) => { write("baseline", value); load(); } },
      ledger: { doc: (id) => ({
        set: async (row) => change((rows) => [...rows.filter((r) => r.id !== id), row]),
        delete: async () => change((rows) => rows.filter((r) => r.id !== id)),
      }) },
    };
    $("ledger-where").textContent = "紀錄只存在這台裝置的這個瀏覽器，不會上傳，清除瀏覽資料就會消失。iPhone 請先加入主畫面再開始記，"
      + "因為 Safari 可能會清掉一週沒打開的網頁資料。請定期匯出 CSV 備份；要搬到其他手機或 Claude 版，也是用 CSV。";
    addEventListener("storage", (e) => { if (e.key?.startsWith(SAVED)) load(); });
    navigator.storage?.persist?.().catch(() => {});
    load();
  }
  function offline() {
    $("ledger-state").textContent = "現在連不到你的帳號，不能記帳。請登入 Claude 後重新打開；計畫與試算照常可用。";
  }

  async function start(kept) {
    $("entry-day").value = today();
    if (kept?.form) {
      for (const key of FORM) if (kept.form[key]) $(`entry-${key}`).value = kept.form[key];
      $(`kind-${kept.form.kind}`).checked = true;
      dayEdited = kept.dayEdited;
    }
    relabel();
    route();
    try {
      const file = (name) => fetch(`market/${name}.json`).then((r) => r.json()).then((d) => useMarket(name, d));
      await Promise.all([Engine.start((done) => {
        $("boot-bar").value = done * 100;
        $("boot-text").textContent = done < 1 ? `正在下載計算程式 ${Math.round(done * 100)}%` : "正在啟動計算程式";
      }), file("prices"), file("dividends")]);
      options = Engine.call("options");
      let local = {};
      try { local = JSON.parse(localStorage.getItem(SAVED + "settings") ?? localStorage.getItem("settings")) ?? {}; } catch { /* 沒存過 */ }
      buildSetup();
      adopt(local);
      compute();
      $("boot").hidden = true;
      await connect();
    } catch (error) {
      console.error(error);
      $("boot-text").textContent = "計算程式沒有載入成功，請確認網路後重新整理。";
      $("boot-bar").hidden = true;
    }
  }

  const hot = self.claude?.hot;
  hot?.snapshot?.(() => ({ form: readForm(), dayEdited }));
  if (hot?.ready) hot.ready(start); else start(hot?.data ?? {});
}
