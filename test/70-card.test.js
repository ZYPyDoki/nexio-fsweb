"use strict";
/* 卡片按钮：打开课表应包成飞书端内 web-view 的 AppLink，而非裸 URL */
require("./helpers");
const card = require("../src/feishu/card");
const core = require("../src/core/shared");

function findButton(cardJson) {
  for (const el of cardJson.elements) {
    if (el.tag === "action") return el.actions[0];
  }
  return null;
}

module.exports = async ({ ok, eq }) => {
  // 1. openInFeishu 包装
  const link = card.openInFeishu("http://kcb.154233.xyz/");
  const u = new URL(link);
  eq("AppLink 域名", u.origin, "https://applink.feishu.cn");
  eq("AppLink 路径", u.pathname, "/client/web_url/open");
  eq("PC 容器模式 window", u.searchParams.get("mode"), "window");
  eq("目标地址完整编码保留", u.searchParams.get("url"), "http://kcb.154233.xyz/");
  eq("空地址原样返回", card.openInFeishu(""), "");

  // 2. 提醒卡片按钮
  const course = { name: "高等数学", classroom: "A101", teacher: "王老师", dayOfWeek: 1, startSection: 1, endSection: 2 };
  const rc = card.buildReminderCard({
    course, tc: core.newTimeConfig(1, "默认"), iso: "2026-11-30", minutes: 5,
    appUrl: "http://kcb.154233.xyz", scheduleName: "我的课表",
  });
  const btn = findButton(rc);
  ok("提醒卡片有按钮", !!btn);
  eq("提醒卡片按钮走 AppLink", btn.url, card.openInFeishu("http://kcb.154233.xyz"));

  // 3. 测试卡片按钮同样走 AppLink；无 appUrl 时不渲染按钮
  const tc2 = card.buildTestCard({ appUrl: "http://kcb.154233.xyz", userName: "张三", leadMinutes: 5 });
  eq("测试卡片按钮走 AppLink", findButton(tc2).url, card.openInFeishu("http://kcb.154233.xyz"));
  eq("无地址时不渲染按钮", findButton(card.buildTestCard({ appUrl: "", userName: "x", leadMinutes: 5 })), null);
};
