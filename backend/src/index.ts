import fs from 'fs';
import path from 'path';
import express from 'express';
import cors from 'cors';
import { UPLOADS_DIR } from './db/connection';
import { initSchema } from './db/schema';
import { seedDemoData } from './db/seed';
import { runThreeWayReconcile } from './services/billing';

import authRoutes from './routes/auth';
import masterRoutes from './routes/master';
import inboundRoutes from './routes/inbound';
import inventoryRoutes from './routes/inventory';
import ordersRoutes from './routes/orders';
import outboundRoutes from './routes/outbound';
import financeRoutes from './routes/finance';
import devicesRoutes from './routes/devices';
import dashboardRoutes from './routes/dashboard';

// 初始化数据库表结构与全场景手机壳演示数据（若为空库）
initSchema();
seedDemoData(false);

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));

// 健康检查
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'pdd-phonecase-erp-backend', time: new Date().toISOString() });
});

// 挂载各业务模块路由（完整覆盖文档表 6-1 接口契约）
app.use('/api/auth', authRoutes);
app.use('/api', masterRoutes);
app.use('/api', inboundRoutes);
app.use('/api', inventoryRoutes);
app.use('/api', ordersRoutes);
app.use('/api', outboundRoutes);
app.use('/api', financeRoutes);
app.use('/api', devicesRoutes);
app.use('/api', dashboardRoutes);

// 若前端已完成 build，则由后端单端口直接托管 SPA 静态资源，实现一条命令即开即用
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
      next();
      return;
    }
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

// 统一兜底错误处理
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[ERP ERROR]', err);
  res.status(500).json({ ok: false, message: err?.message || '服务端内部错误' });
});

// 每日定时三方对账（每 24 小时自动执行一次，亦可在财务页手动触发）
setInterval(() => {
  try {
    runThreeWayReconcile('DAILY_SCHEDULER');
  } catch (err) {
    console.error('[DAILY RECONCILE ERROR]', err);
  }
}, 24 * 60 * 60 * 1000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[ERP Backend] 手机壳店仓合一仓储 ERP 后端已启动: http://127.0.0.1:${PORT}`);
});
