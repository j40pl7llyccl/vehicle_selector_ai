
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createProxyMiddleware } from 'http-proxy-middleware';
import dotenv from 'dotenv';

// 載入 .env 設定
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

// 1. 代理 Ollama 請求 (解決 CORS 問題，並讓同仁能共用您的 Ollama)
app.use('/api/ollama', createProxyMiddleware({
  target: OLLAMA_URL,
  changeOrigin: true,
  pathRewrite: {
    '^/api/ollama': '', // 移除路徑中的 /api/ollama，轉發給本地的 11434
  },
  onProxyReq: (proxyReq, req, res) => {
    // 增加逾時設定，因為 AI 推論較久
    proxyReq.setTimeout(300000); // 5 分鐘
  }
}));

// 2. 靜態檔案路徑 (打包後的 React 檔案)
app.use(express.static(path.join(__dirname, 'dist')));

// 3. 所有其他請求都導向 index.html (支援 SPA 路由)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('================================================');
  console.log(`🚀 車輛照片篩選系統已啟動！`);
  console.log(`內部存取: http://localhost:${PORT}`);
  console.log(`區域網分享: http://<您的電腦IP>:${PORT}`);
  console.log(`AI 引擎對接: ${OLLAMA_URL}`);
  console.log('================================================');
  console.log('提示: 請先確認您已執行 npm run build 打包前端。');
});
