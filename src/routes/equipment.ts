import { Hono } from 'hono';
import type { AppEnv } from '@/types/env';
import { createDb } from '@/db/client';
import { EquipmentService } from '@/services/equipment.service';
import { EquipmentReportService } from '@/services/equipment-report.service';
import { MaintenanceReportService } from '@/services/maintenance-report.service';
import { validate, validateQuery } from '@/middleware/validation';
import { rbac, extractRole, viewerFrom } from '@/middleware/rbac';
import { createEquipmentSchema, updateEquipmentStatusSchema } from '@/validators/equipment.schema';
import {
  createEquipmentReportSchema,
  createMaintenanceTicketSchema,
  dismissReportSchema,
  type CreateMaintenanceTicketBody,
} from '@/validators/equipment-report.schema';
import { maintenanceRangeQuerySchema } from '@/validators/report.schema';
import type { z } from 'zod';

export const equipmentRoutes = new Hono<AppEnv>();

// POST /equipment — create equipment (staff, maintenance)
equipmentRoutes.post(
  '/',
  rbac(['staff', 'maintenance']),
  validate(createEquipmentSchema),
  async (c) => {
    const db = createDb(c.env.DB);
    const service = new EquipmentService(db);
    const body = c.get('validatedBody') as z.infer<typeof createEquipmentSchema>;

    const item = await service.create(c.get('user').sub, body);
    return c.json(item, 201);
  }
);

// ─── Equipment Report routes (must be before generic /:id routes) ─────────

// POST /equipment/reports — any authenticated user. Opens a ticket for one
// equipment (`equipmentId`) or for the room by category (`spaceId` +
// `category`, MEL-026); the validator enforces exactly one target.
equipmentRoutes.post('/reports', validate(createMaintenanceTicketSchema), async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const user = c.get('user');
  const body = c.get('validatedBody') as CreateMaintenanceTicketBody;
  const input = body.equipmentId
    ? { equipmentId: body.equipmentId, description: body.description, severity: body.severity }
    : { spaceId: body.spaceId!, category: body.category!, description: body.description, severity: body.severity };
  const report = await service.create(user.sub, extractRole(user) ?? 'student', input);
  return c.json(report, 201);
});

// GET /equipment/reports/pending — staff/maintenance
equipmentRoutes.get('/reports/pending', rbac(['staff', 'maintenance']), async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const user = c.get('user');

  const status = c.req.query('status') ?? 'pending';
  const spaceId = c.req.query('spaceId');
  const page = parseInt(c.req.query('page') ?? '1', 10);
  const limit = parseInt(c.req.query('limit') ?? '20', 10);

  const reports = await service.listPending({ status, spaceId, page, limit });
  return c.json(reports);
});

// GET /equipment/reports/mine — current user
equipmentRoutes.get('/reports/mine', async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const user = c.get('user');

  const page = parseInt(c.req.query('page') ?? '1', 10);
  const limit = parseInt(c.req.query('limit') ?? '20', 10);

  const reports = await service.listByUser(viewerFrom(user), page, limit);
  return c.json(reports);
});

// PATCH /equipment/reports/:id/acknowledge — staff/maintenance
equipmentRoutes.patch('/reports/:id/acknowledge', rbac(['staff', 'maintenance']), async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const report = await service.acknowledge(c.req.param('id'), c.get('user').sub);
  return c.json(report);
});

// PATCH /equipment/reports/:id/resolve — staff/maintenance
equipmentRoutes.patch('/reports/:id/resolve', rbac(['staff', 'maintenance']), async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const report = await service.resolve(c.req.param('id'), c.get('user').sub);
  return c.json(report);
});

// PATCH /equipment/reports/:id/dismiss — staff/maintenance
equipmentRoutes.patch(
  '/reports/:id/dismiss',
  rbac(['staff', 'maintenance']),
  validate(dismissReportSchema),
  async (c) => {
    const db = createDb(c.env.DB);
    const service = new EquipmentReportService(db);
    const body = c.get('validatedBody') as z.infer<typeof dismissReportSchema>;
    const report = await service.dismiss(c.req.param('id'), c.get('user').sub, body.reason);
    return c.json(report);
  }
);

// ─── Per-equipment report routes ──────────────────────────────────────────

// POST /equipment/:id/reports — any authenticated user
equipmentRoutes.post(
  '/:id/reports',
  validate(createEquipmentReportSchema),
  async (c) => {
    const db = createDb(c.env.DB);
    const service = new EquipmentReportService(db);
    const user = c.get('user');
    const body = c.get('validatedBody') as z.infer<typeof createEquipmentReportSchema>;
    const report = await service.create(user.sub, extractRole(user) ?? 'student', {
      equipmentId: c.req.param('id'),
      ...body,
    });
    return c.json(report, 201);
  }
);

// GET /equipment/:id/maintenance-report — staff/maintenance (MEL-013)
equipmentRoutes.get(
  '/:id/maintenance-report',
  rbac(['staff', 'maintenance']),
  validateQuery(maintenanceRangeQuerySchema),
  async (c) => {
    const db = createDb(c.env.DB);
    const service = new MaintenanceReportService(db);
    const range = c.get('validatedQuery') as z.infer<typeof maintenanceRangeQuerySchema>;
    return c.json(await service.getEquipmentReport(c.req.param('id'), range));
  }
);

// GET /equipment/:id/reports — any authenticated user
equipmentRoutes.get('/:id/reports', async (c) => {
  const db = createDb(c.env.DB);
  const service = new EquipmentReportService(db);
  const reports = await service.listByEquipment(c.req.param('id'), viewerFrom(c.get('user')));
  return c.json(reports);
});

// ─── Existing routes ─────────────────────────────────────────────────────

// PATCH /equipment/:id/status — update status (staff, maintenance)
equipmentRoutes.patch(
  '/:id/status',
  rbac(['staff', 'maintenance']),
  validate(updateEquipmentStatusSchema),
  async (c) => {
    const db = createDb(c.env.DB);
    const service = new EquipmentService(db);
    const body = c.get('validatedBody') as z.infer<typeof updateEquipmentStatusSchema>;

    const item = await service.updateStatus(c.req.param('id'), c.get('user').sub, body);
    return c.json(item);
  }
);

