import "dotenv/config";
import express from "express";
import cors from "cors";
import { randomBytes } from "node:crypto";
import rateLimit from "express-rate-limit";
import { MongoClient, ObjectId } from "mongodb";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.DB_NAME || "portfolio");

const app = express();
app.set("trust proxy", 1);
app.use(cors({ origin: process.env.CLIENT_URL?.split(",") }));
app.use(express.json({ limit: "100kb" }));

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

const toProject = (p) => ({
    ...p,
    title: p.title ?? p.projectName,
    description: p.description ?? p.details,
    tech: p.tech ?? (Array.isArray(p.technologies) ? p.technologies.map((t) => t.trim()).join(", ") : p.technologies),
    link: p.link ?? p.websiteLink,
    image: p.image ?? p.thumbnail,
});

const admin = async (req, res, next) => {
    try {
        const token = req.headers.authorization?.split(" ")[1];
        const user = await getAuth().verifyIdToken(token);
        if (!user.email_verified || user.email !== process.env.ADMIN_EMAIL) {
            return res.status(403).json({ message: "Admin only" });
        }
        next();
    } catch {
        res.status(401).json({ message: "Please sign in" });
    }
};

const allowed = ["projects", "skills", "experience", "certificates", "messages"];
const check = (req, res, next) =>
    allowed.includes(req.params.name) ? next() : res.status(404).end();

app.get("/api/content", wrap(async (req, res) => {
    const [profile, projects, skills, experience, certificates] = await Promise.all([
        db.collection("profile").findOne({}),
        db.collection("projects").find().sort({ _id: -1 }).toArray(),
        db.collection("skills").find().toArray(),
        db.collection("experience").find().sort({ from: -1 }).toArray(),
        db.collection("certificates").find().toArray(),
    ]);
    res.json({ profile, projects: projects.map(toProject), skills: skills.filter((s) => s.title), experience, certificates });
}));

app.post("/api/messages", rateLimit({ windowMs: 15 * 60 * 1000, limit: 5 }), wrap(async (req, res) => {
    const { name, email, message } = req.body;
    const valid = [name, email, message].every((v) => typeof v === "string" && v.trim() && v.length <= 2000);
    if (!valid) return res.status(400).json({ message: "Fill in all fields" });
    const code = randomBytes(8).toString("hex");
    await db.collection("messages").insertOne({ code, status: "Open", name, email, message, createdAt: new Date() });
    res.status(201).json({ code });
}));

app.get("/api/tickets/:code", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }), wrap(async (req, res) => {
    const ticket = await db.collection("messages").findOne(
        { code: req.params.code },
        { projection: { _id: 0, status: 1, message: 1, reply: 1 } }
    );
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });
    res.json(ticket);
}));

app.put("/api/profile", admin, wrap(async (req, res) => {
    const { _id, ...data } = req.body;
    await db.collection("profile").updateOne({}, { $set: data }, { upsert: true });
    res.json({ ok: true });
}));

app.get("/api/admin/:name", admin, check, wrap(async (req, res) => {
    const list = await db.collection(req.params.name).find().sort({ _id: -1 }).toArray();
    res.json(req.params.name === "projects" ? list.map(toProject) : list);
}));

app.post("/api/admin/:name", admin, check, wrap(async (req, res) => {
    const { _id, ...data } = req.body;
    await db.collection(req.params.name).insertOne(data);
    res.status(201).json({ ok: true });
}));

app.put("/api/admin/:name/:id", admin, check, wrap(async (req, res) => {
    const { _id, ...data } = req.body;
    await db.collection(req.params.name).updateOne({ _id: new ObjectId(req.params.id) }, { $set: data });
    res.json({ ok: true });
}));

app.delete("/api/admin/:name/:id", admin, check, wrap(async (req, res) => {
    await db.collection(req.params.name).deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
}));

app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ message: "Something went wrong" });
});

app.listen(process.env.PORT || 5000, () => console.log("API running"));
