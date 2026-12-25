import { once } from "node:events";

export async function serve(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return (path, options) =>
    globalThis.fetch(
      "http://127.0.0.1:" + server.address().port + path,
      options,
    );
}
