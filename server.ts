import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { requireAuth, AuthRequest } from './src/middleware/auth.ts';
import { getOrCreateUser } from './src/db/users.ts';
import { db } from './src/db/index.ts';
import { users, workTypes, assignments, approvals, payments } from './src/db/schema.ts';
import { eq, desc, and } from 'drizzle-orm';
import { adminAuth } from './src/lib/firebase-admin.ts';

async function startServer() {
  const app = express();
  const PORT = 3000;
  app.use(express.json());

  // Authenticate user and sync to DB
  app.post("/api/auth/sync", requireAuth, async (req: AuthRequest, res) => {
    try {
      const user = req.user!;
      const dbUser = await getOrCreateUser(user.uid, user.email || '', user.name || 'User');
      res.json(dbUser);
    } catch (error: any) {
      console.error(error);
      res.status(403).json({ error: error.message || "Failed to sync user" });
    }
  });

  // Admin middleware
  const requireAdmin = async (req: AuthRequest, res: express.Response, next: express.NextFunction) => {
    try {
      const dbUser = await db.select().from(users).where(eq(users.uid, req.user!.uid));
      if (!dbUser.length || dbUser[0].role !== 'admin') {
        res.status(403).json({ error: "Forbidden: Admins only" });
        return;
      }
      next();
    } catch (e) {
      res.status(500).json({ error: "Server error" });
    }
  };

  // Workers
  app.get("/api/workers", requireAuth, async (req, res) => {
    try {
      const allUsers = await db.select().from(users).where(eq(users.role, 'worker')).orderBy(desc(users.createdAt));
      res.json(allUsers);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.post("/api/workers", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { name, mobile, email, status, password } = req.body;
      if (!email || !password) {
        res.status(400).json({ error: "Email and password are required" });
        return;
      }
      
      let fbUser;
      try {
        fbUser = await adminAuth.createUser({
          email,
          password,
          displayName: name,
        });
      } catch (fbError: any) {
        if (fbError.code === 'auth/email-already-exists') {
           fbUser = await adminAuth.getUserByEmail(email);
           await adminAuth.updateUser(fbUser.uid, { password, displayName: name });
        } else {
           res.status(400).json({ error: fbError.message });
           return;
        }
      }

      const result = await db.insert(users).values({ 
        uid: fbUser.uid,
        name, 
        mobile, 
        email, 
        status, 
        role: 'worker' 
      }).returning();
      res.json(result[0]);
    } catch (error) {
      console.error("Database error:", error);
      res.status(500).json({ error: "Database error" });
    }
  });

  app.put("/api/workers/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { name, mobile, status } = req.body;
      const result = await db.update(users)
        .set({ name, mobile, status })
        .where(eq(users.id, parseInt(req.params.id)))
        .returning();
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  // Work Types
  app.get("/api/work-types", requireAuth, async (req, res) => {
    try {
      const types = await db.select().from(workTypes).orderBy(desc(workTypes.createdAt));
      res.json(types);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.post("/api/work-types", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { workName, labourRate, image, status } = req.body;
      const result = await db.insert(workTypes).values({ workName, labourRate, image, status }).returning();
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.put("/api/work-types/:id", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { workName, labourRate, image, status } = req.body;
      const result = await db.update(workTypes)
        .set({ workName, labourRate, image, status })
        .where(eq(workTypes.id, parseInt(req.params.id)))
        .returning();
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  // Assignments
  app.get("/api/assignments", requireAuth, async (req: AuthRequest, res) => {
    try {
      const dbUser = (await db.select().from(users).where(eq(users.uid, req.user!.uid)))[0];
      const allAssignments = await db.query.assignments.findMany({
        where: dbUser.role === 'admin' ? undefined : eq(assignments.workerId, dbUser.id),
        with: {
          worker: true,
          workType: true,
          approval: true,
        },
        orderBy: [desc(assignments.createdAt)],
      });
      res.json(allAssignments);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.post("/api/assignments", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { workerId, workTypeId, assignedPieces, assignedDate, assignedTime } = req.body;
      const result = await db.insert(assignments).values({
        workerId, workTypeId, assignedPieces, assignedDate, assignedTime, status: 'pending'
      }).returning();
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.post("/api/assignments/:id/approve", requireAuth, requireAdmin, async (req, res) => {
    try {
      const assignmentId = parseInt(req.params.id);
      const { returnedPieces } = req.body;
      
      const assignment = (await db.select().from(assignments).where(eq(assignments.id, assignmentId)))[0];
      if (!assignment || assignment.status !== 'pending') {
         res.status(400).json({ error: "Invalid or already approved assignment" });
         return;
      }
      const workType = (await db.select().from(workTypes).where(eq(workTypes.id, assignment.workTypeId)))[0];

      const shortagePieces = assignment.assignedPieces - returnedPieces;
      const approvedAmount = returnedPieces * Number(workType.labourRate);
      const approvedDate = new Date().toISOString().split('T')[0];

      const result = await db.insert(approvals).values({
        assignmentId,
        returnedPieces,
        shortagePieces,
        approvedAmount: approvedAmount.toString(),
        approvedDate,
      }).returning();

      await db.update(assignments).set({ status: 'approved' }).where(eq(assignments.id, assignmentId));
      
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  // Payments
  app.get("/api/payments", requireAuth, async (req: AuthRequest, res) => {
    try {
      const dbUser = (await db.select().from(users).where(eq(users.uid, req.user!.uid)))[0];
      const allPayments = await db.query.payments.findMany({
        where: dbUser.role === 'admin' ? undefined : eq(payments.workerId, dbUser.id),
        with: { worker: true },
        orderBy: [desc(payments.createdAt)],
      });
      res.json(allPayments);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  app.post("/api/payments", requireAuth, requireAdmin, async (req, res) => {
    try {
      const { workerId, amount, paymentMode, paymentDate, notes } = req.body;
      const result = await db.insert(payments).values({
        workerId, amount, paymentMode, paymentDate, notes
      }).returning();
      res.json(result[0]);
    } catch (error) {
      res.status(500).json({ error: "Database error" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
