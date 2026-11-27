"use strict";
/* 课前提醒卡片
   遵循飞书消息卡片设计规范：单聊用常规标题（不滥用彩色）、正文 14px、
   备注 12px 灰、双列字段短文本、留白代替分割线、一屏一个主按钮。 */
const core = require("../core/shared");

function hm(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function sectionText(c) {
  return c.startSection === c.endSection
    ? `第 ${c.startSection} 节`
    : `第 ${c.startSection}–${c.endSection} 节`;
}

function dateText(iso) {
  return `${Number(iso.slice(5, 7))} 月 ${Number(iso.slice(8, 10))} 日`;
}

/** 把访问地址包成 AppLink：点卡片按钮在飞书客户端内置 web-view 打开网页应用
    （PC 独立窗口 / 移动端应用内页），而不是跳系统浏览器。
    官方协议：applink-protocol/supported-protocol/open-the-web-view-in-feishu */
function openInFeishu(appUrl) {
  if (!appUrl) return appUrl;
  return `https://applink.feishu.cn/client/web_url/open?mode=window&url=${encodeURIComponent(appUrl)}`;
}

/** 纯函数：课程 + 作息 → 卡片 JSON */
function buildReminderCard({ course, tc, iso, minutes, appUrl, scheduleName }) {
  const startMin = core.effectiveCourseStart(course, tc);
  const endMin = core.effectiveCourseEnd(course, tc);
  const span = startMin != null && endMin != null ? `${hm(startMin)}–${hm(endMin)}` : "";
  const name = course.name || "特殊课程";

  const elements = [
    {
      tag: "div",
      text: { tag: "lark_md", content: `**${name}**\n${span} · ${sectionText(course)}` },
    },
  ];

  const fields = [];
  if (course.classroom) fields.push({ is_short: true, text: { tag: "lark_md", content: `**教室**\n${course.classroom}` } });
  if (course.teacher) fields.push({ is_short: true, text: { tag: "lark_md", content: `**教师**\n${course.teacher}` } });
  if (!fields.length) {
    fields.push({ is_short: true, text: { tag: "lark_md", content: `**日期**\n${dateText(iso)}` } });
    fields.push({ is_short: true, text: { tag: "lark_md", content: `**周次**\n${scheduleName || "我的课表"}` } });
  }
  elements.push({ tag: "div", fields });

  const noteParts = [dateText(iso), `提前 ${minutes} 分钟`];
  if (course.classroom && course.teacher) noteParts.push(scheduleName || "我的课表");
  elements.push({ tag: "note", elements: [{ tag: "plain_text", content: noteParts.join(" · ") }] });

  if (appUrl) {
    elements.push({
      tag: "action",
      actions: [{
        tag: "button",
        text: { tag: "plain_text", content: "打开课表" },
        type: "primary",
        url: openInFeishu(appUrl),
      }],
    });
  }

  return {
    config: { wide_screen_mode: true, enable_forward: true },
    header: { title: { tag: "plain_text", content: `⏰ ${minutes} 分钟后上课` } },
    elements,
  };
}

function buildTestCard({ appUrl, userName, leadMinutes }) {
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: "plain_text", content: "✅ 上课提醒已接通" } },
    elements: [
      { tag: "div", text: { tag: "lark_md", content: `**${userName || "同学"}**，你的课前提醒已经生效。\n之后每节课开始前 ${leadMinutes} 分钟，会自动收到这样一张卡片。` } },
      { tag: "note", elements: [{ tag: "plain_text", content: "Nexio 课程表 · 服务端定时推送，关掉页面也会送达" }] },
      ...(appUrl ? [{
        tag: "action",
        actions: [{ tag: "button", text: { tag: "plain_text", content: "打开课表" }, type: "primary", url: openInFeishu(appUrl) }],
      }] : []),
    ],
  };
}

module.exports = { buildReminderCard, buildTestCard, openInFeishu, hm, sectionText, dateText };
