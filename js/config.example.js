/**
 * ============================================
 * config.example.js - 云端服务配置模板
 * ============================================
 *
 * 使用方法：
 *   1. 复制本文件为 config.js（同目录）
 *   2. 把下面的占位符换成你自己的服务器地址和密钥
 *   3. config.js 已被 .gitignore 排除，不会被提交到仓库
 *
 * 后端 = PostgreSQL + PostgREST + storage-server.js + 写代理 api-server.js。
 * 前端只认 /rest/v1/、/storage/v1/object/ 和 /api/* 这几套接口，
 * 只要后端兼容这些接口，填自己的地址与写密钥即可。
 */
const CLOUD_CONFIG = {
  SUPABASE_URL: 'http://你的服务器IP或域名',
  SUPABASE_ANON_KEY: 'self-hosted',
  // 写操作密钥：所有写请求走服务端 /api/write，带这个密钥。
  // 请换成你自己的随机字符串，并与服务端 api-server.js 保持一致。
  WRITE_KEY: '换成你自己的写密钥',
};
