/* PM2 配置：宝塔「Node 项目」可直接选用本文件
   端口不写死在这里，读 .env 的 PORT（与面板「项目端口」、反代目标保持一致）。
   必须 fork 单实例——cluster 多实例会让同一节课被重复推送。 */
module.exports = {
  apps: [
    {
      name: "nexio-schedule",
      script: "./src/index.js",
      cwd: __dirname,
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      kill_timeout: 5000,
      time: true,
      out_file: "./logs/out.log",
      error_file: "./logs/error.log",
      merge_logs: true,
      env: {
        NODE_ENV: "production",
        TZ: "Asia/Shanghai",
      },
    },
  ],
};
