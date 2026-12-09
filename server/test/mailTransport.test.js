const { test } = require("node:test");
const assert = require("node:assert/strict");
const nodemailer = require("nodemailer");

test("mail transport composes account and support messages without external delivery", async (t) => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  t.after(() => transport.close());
  for (const content of [
    { html: '<p>Reset password: <a href="https://dockvision.example/set-new-password?token=fixture">Reset</a></p>' },
    { replyTo: "reviewer@example.com", text: "Support request\nMultiline message" },
  ]) {
    const result = await transport.sendMail({
      from: "support@example.com", to: "reviewer@example.com", subject: "DockVision", ...content,
    });
    assert.deepEqual(result.envelope, { from: "support@example.com", to: ["reviewer@example.com"] });
    const message = result.message.toString("utf8");
    assert.match(message, /Subject: DockVision/);
    if (content.html) assert.match(message, /Content-Type: text\/html/);
    else {
      assert.match(message, /Reply-To: reviewer@example.com/);
      assert.match(message, /Support request\r?\nMultiline message/);
    }
  }
});