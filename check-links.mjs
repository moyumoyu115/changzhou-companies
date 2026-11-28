#!/usr/bin/env node
/**
 * 链接巡检 —— 检查 index.html 里所有外链是否还能打开
 *
 * 用法：node check-links.mjs
 * 输出：控制台表格 + link-status.json + 更新页面底部的巡检行
 *
 * 说明：只判断「链接能不能打开」，不判断「岗位还在不在」。
 *       招聘平台的公司页可能还在，但具体岗位早已下线，脚本看不到这一层。
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.join(HERE, "index.html");
const STATUS = path.join(HERE, "link-status.json");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// 命中这些词，说明撞上了验证码 / 风控页，不代表链接失效
const BLOCK_WORDS = ["安全验证", "访问过于频繁", "请完成验证", "滑动验证", "人机验证", "拖动滑块"];

// 页面标题像这些，说明是 JS 空壳或被拦截，内容不可信
const SHELL_TITLES = ["天眼查", "企查查", "爱企查", "BOSS直聘", "智联招聘"];

/** 从公司全称里取一个用于匹配的关键词，如「江苏迪莫工业智能科技有限公司」→「迪莫」 */
function coreName(full) {
  return full
    .replace(/[（(].*?[)）]/g, "")
    .replace(/^(江苏|常州|中国)/, "")
    .replace(/(股份有限公司|有限责任公司|有限公司)$/, "")
    .replace(/(科技|技术|智能|工业|纺织品|股份)$/, "")
    .slice(0, 2);
}

/** 从页面内嵌的 JSON 数据块里取出公司名与外链 */
function parseCompanies(html) {
  const block = html.match(
    /<script type="application\/json" id="company-data">([\s\S]*?)<\/script>/
  );
  if (!block) throw new Error("没有找到内嵌数据块 #company-data，页面结构可能变了");
  return JSON.parse(block[1]).map((item) => ({
    company: item.name,
    job: item.job,
    platform: item.platform,
    links: [item.businessUrl, item.platformUrl].filter(Boolean),
  }));
}

async function probe(url, keyword) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);

  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, "accept-language": "zh-CN,zh;q=0.9" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    const html = await res.text();
    const ms = Date.now() - started;

    const status = res.status;
    const finalUrl = res.url;
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [, ""])[1].trim();

    if (status === 404 || status === 410) {
      return { state: "dead", status, ms, title, note: `HTTP ${status}` };
    }
    if (status >= 500) {
      return { state: "dead", status, ms, title, note: `服务端错误 HTTP ${status}` };
    }
    if (status >= 400) {
      return { state: "unknown", status, ms, title, note: `HTTP ${status}，可能是风控` };
    }
    const blocked = BLOCK_WORDS.find((w) => html.includes(w));
    if (blocked) {
      return { state: "unknown", status, ms, title, note: `撞到「${blocked}」` };
    }
    if (/login|passport|signin/i.test(finalUrl)) {
      return { state: "unknown", status, ms, title, note: "被重定向到登录页" };
    }
    // 标题只是站点名 → JS 空壳或反爬页，内容不可信
    if (!title || SHELL_TITLES.some((t) => title.startsWith(t))) {
      return { state: "unknown", status, ms, title, note: "页面未渲染出内容" };
    }
    if (keyword && !html.includes(keyword)) {
      return { state: "unknown", status, ms, title, note: `正文里没找到「${keyword}」` };
    }
    return { state: "ok", status, ms, title, note: "" };
  } catch (err) {
    const ms = Date.now() - started;
    const reason = err.name === "AbortError" ? "超时 25 秒" : err.message;
    // 网络层失败（超时、连接被重置、DNS 解析失败）分不清是「链接挂了」还是「本机/机房网络问题」，
    // 尤其 GitHub Actions 是海外 IP，国内站点经常连不上。这种情况记为无法判定，不算失效。
    return { state: "unknown", status: 0, ms, title: "", note: `请求失败：${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

function fmt(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return {
    date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
    time: `${p(d.getHours())}:${p(d.getMinutes())}`,
  };
}

const html = await readFile(PAGE, "utf8");
const rows = parseCompanies(html);
const results = [];

for (const row of rows) {
  if (row.links.length === 0) {
    results.push({ ...row, url: "", state: "none", note: "没有可检查的链接" });
    continue;
  }
  for (const url of row.links) {
    const keyword = coreName(row.company);
    process.stdout.write(`检查 ${row.company} → ${url.slice(0, 58)} … `);
    const r = await probe(url, keyword);
    console.log(`${r.state} (${r.status}, ${r.ms}ms)${r.note ? " · " + r.note : ""}`);
    results.push({ ...row, url, ...r });
    await new Promise((res) => setTimeout(res, 1200)); // 放慢，别给对方站点压力
  }
}

const count = (s) => results.filter((r) => r.state === s).length;
const now = fmt(Date.now());

console.log("\n" + "=".repeat(66));
console.log(`正常 ${count("ok")} · 失效 ${count("dead")} · 无法判定 ${count("unknown")} · 未配置 ${count("none")}`);
console.log("=".repeat(66));

// 写 JSON，方便以后做徽章或历史记录
await writeFile(
  STATUS,
  JSON.stringify({ checkedAt: new Date().toISOString(), summary: {
    ok: count("ok"), dead: count("dead"), unknown: count("unknown"), none: count("none"),
  }, results }, null, 2) + "\n",
  "utf8"
);

// 更新页面底部的巡检行（不动「查询日期」，那是你人工核对的日期）
//
// 页面上只交代两件确定的事：哪一天巡检过，以及有没有链接真的失效。
// 「无法判定」是脚本的能力边界（对方要求登录、内容靠 JS 渲染），
// 不该印在给读者看的页面上；完整三态结果留在 link-status.json 和 Actions 日志里。
const deadTotal = count("dead");
const line =
  `<p>链接巡检：${now.date}` +
  (deadTotal ? ` · ${deadTotal} 条链接已失效` : "") +
  `</p>`;
const marker = /<!-- CHECK:START -->[\s\S]*?<!-- CHECK:END -->/;
if (marker.test(html)) {
  const next = html.replace(marker, `<!-- CHECK:START -->\n      ${line}\n      <!-- CHECK:END -->`);
  await writeFile(PAGE, next, "utf8");
  console.log("页面底部巡检行已更新。");
} else {
  console.log("提醒：index.html 里没找到 CHECK 标记，跳过页面更新。");
}

if (count("dead") > 0) process.exitCode = 1;
