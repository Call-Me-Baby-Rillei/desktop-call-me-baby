async function post(path, data, cookie = "") {
  const res = await fetch("http://127.0.0.1:18080/" + path, {
    method: "POST",
    headers: {
      Origin: "https://cmb.test",
      Cookie: cookie,
      "Content-type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw Error(await res.text());
  return {
    body: await res.json(),
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
}
async function register(username, invite) {
  const password = process.env.TEST_PASSWORD;
  return post("auth/register", {
    username,
    email: username + "@example.test",
    password,
    repeat: password,
    invite,
  });
}
(async () => {
  const { cookie } = await register("Native", process.env.ADMIN_SETUP_TOKEN);
  const { body } = await post("invites", { uses: 1, hours: 1 }, cookie);
  await register("Browser", body.code);
  // Banco novo: o servidor e o canal recebem o id 1, usado pelo teste nativo.
  const server = await post("servers", { name: "Teste" }, cookie);
  await post(`servers/${server.body.id}/channels`, { name: "Sala" }, cookie);
})();
