import { open, test } from "nsh/test";

test("lab skeleton boots", async () => {
  const app = await open("./App.tsx");
  await app.waitFor("text:Intelligent UI Lab");
  await app.waitFor("text:Protocol iui/1");
});
