import express from 'express';
import { createKnowledgeRouter } from './routes/knowledge.js';
import { createTrainingRouter } from './routes/training.js';
import { createMonthlyQuizRouter } from './routes/monthly-quizzes.js';
import { createCertificateRouter } from './routes/certificates.js';
import { createCommunityRouter } from './routes/community.js';
import { createCommunityMedia } from './community/media-service.js';
import { createAdminCommunityRouter } from './routes/admin-community.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createAuditRouter } from './routes/audit.js';
import { createSecurityAnalyticsRouter } from './routes/security-analytics.js';
import { createAwarenessAnalyticsRouter } from './routes/awareness-analytics.js';
import { createIncidentAwarenessRouter } from './routes/incident-awareness.js';
import { createNotificationRouter } from './routes/notifications.js';
import { createIncidentRouter } from './routes/incidents.js';
import { createAnalysisEscalationRouter } from './routes/analysis-escalations.js';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { createDatabaseClient } from './config/database.js';
import { createAuthRouter } from './routes/auth.js';
import {
  createAdminUsersRouter,
  createAccountSetupRouter,
  createAdminInviteRouter,
  createRegistrationRouter,
} from './routes/admin-users.js';
import { createDisclaimerRouter } from './routes/disclaimers.js';
import { createEmailAnalysisRouter } from './routes/email-analysis.js';
import { createUrlAnalysisRouter } from './routes/url-analysis.js';
import { createFileAnalysisRouter } from './routes/file-analysis.js';
import { createChatRouter } from './routes/chat.js';
import { createToolApprovalRouter } from './routes/tool-approvals.js';
import { createApprovalService } from './ai/tools/approval-service.js';
import { createAnalysisGate } from './analyzers/analysis-gate.js';
import { createThreatIntelligence } from './services/threat-intelligence.js';
import { healthRouter } from './routes/health.js';
import { createAuthenticate } from './middleware/authenticate.js';
import { requireRole } from './middleware/authorize.js';
import { errorHandler, notFound } from './middleware/error-handler.js';

export function createApp(config, dependencies = {}) {
  const app = express();
  const database = dependencies.database ?? createDatabaseClient();
  const threatIntelligence = createThreatIntelligence({ apiKey: config.virusTotalApiKey });
  const gates = { EMAIL: createAnalysisGate('EMAIL'), URL: createAnalysisGate('URL') };
  app.locals.database = database;
  app.disable('x-powered-by');
  // Address-based limits need the real client address. Only a same-host reverse proxy may supply it;
  // forwarded headers from any other peer stay ignored so they cannot be used to evade a limit.
  if (config.trustedProxy === 'loopback') app.set('trust proxy', 'loopback');
  app.use(helmet());
  app.use(
    cors({
      origin: config.trustedOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'],
    }),
  );
  app.use(cookieParser());
  app.use('/api/knowledge', createKnowledgeRouter({ database, config, ...dependencies.knowledge }));
  app.use('/api/admin/users', createAdminUsersRouter({ database, config }));
  app.use('/api/auth/setup', createAccountSetupRouter({ database, config }));
  app.use('/api/admin/invites', createAdminInviteRouter({ database, config }));
  app.use('/api/auth/register', createRegistrationRouter({ database, config }));
  app.use('/api/admin/training', createTrainingRouter({ database, config, admin: true }));
  app.use('/api/training', createTrainingRouter({ database, config }));
  app.use(
    '/api/admin/monthly-quizzes',
    createMonthlyQuizRouter({ database, config, admin: true, ...dependencies.monthlyQuizzes }),
  );
  app.use('/api/monthly-quizzes', createMonthlyQuizRouter({ database, config }));
  app.use('/api/admin/certificates', createCertificateRouter({ database, config, admin: true }));
  app.use('/api/certificates', createCertificateRouter({ database, config }));
  const communityMedia = createCommunityMedia({ database, config, ...dependencies.communityMedia });
  app.locals.communityMedia = communityMedia;
  app.use('/api/community', createCommunityRouter({ database, config, media: communityMedia }));
  app.use('/api/admin/community', createAdminCommunityRouter({ database, config, media: communityMedia }));
  app.use('/api/admin/dashboard', createDashboardRouter({ database, config }));
  app.use('/api/admin/audit', createAuditRouter({ database, config }));
  app.use('/api/admin/analytics', createSecurityAnalyticsRouter({ database, config }));
  app.use('/api/admin/analytics', createAwarenessAnalyticsRouter({ database, config }));
  app.use('/api/admin/incident-awareness', createIncidentAwarenessRouter({ database, config }));
  app.use('/api/notifications', createNotificationRouter({ database, config }));
  app.use('/api/admin/incidents', createIncidentRouter({ database, config, admin: true }));
  app.use('/api/incidents', createIncidentRouter({ database, config }));
  app.use('/api/analysis-escalations', createAnalysisEscalationRouter({ database, config }));
  // Email has its own bounded parser after authentication and acknowledgement.
  app.use(
    '/api/analysis/email',
    createEmailAnalysisRouter({ database, config, ...dependencies.emailAnalysis, gate: gates.EMAIL }),
  );
  app.use(
    '/api/analysis/url',
    createUrlAnalysisRouter({ database, config, threatIntelligence, ...dependencies.urlAnalysis, gate: gates.URL }),
  );
  app.use(
    '/api/analysis/file',
    createFileAnalysisRouter({ database, config, threatIntelligence, ...dependencies.fileAnalysis }),
  );
  const approvalOptions = {
    database,
    config,
    gates,
    threatIntelligence,
    emailAnalyzer: dependencies.emailAnalysis?.analyzer,
    urlAnalyzer: dependencies.urlAnalysis?.analyzer,
  };
  const approvals = createApprovalService(approvalOptions);
  app.use('/api/chat', createChatRouter({ database, config, ...dependencies.chat, approvals }));
  app.use('/api/tool-approvals', createToolApprovalRouter({ ...approvalOptions, service: approvals }));
  app.use(express.json({ limit: '32kb', strict: true }));
  app.use('/api/health', healthRouter);
  app.use('/api/auth', createAuthRouter({ database, config }));
  app.use('/api/disclaimers', createDisclaimerRouter({ database, config }));
  const authenticate = createAuthenticate({ database, config });
  const workspace = (area) => (_req, res) => res.set('Cache-Control', 'no-store').json({ area });
  app.get('/api/employee/workspace', authenticate, requireRole('EMPLOYEE'), workspace('employee'));
  app.get('/api/admin/workspace', authenticate, requireRole('IT_SECURITY_ADMIN'), workspace('admin'));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
