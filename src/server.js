import express from "express";

const app = express();
const port = Number(process.env.PORT || 3000);

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.listen(port, "127.0.0.1", () => {
  console.log(`Listening on http://127.0.0.1:${port}`);
});
