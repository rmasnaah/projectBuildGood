import { createEnvironmentTwilioClient } from "../server/twilio";

// Read-only connectivity check: intentionally outputs no credentials, account
// identifiers, phone numbers, message records or other customer data.
const client = createEnvironmentTwilioClient();
if (!client.configured()) {
  console.error(client.configurationError());
  process.exitCode = 1;
} else {
  try {
    const [senders, accountType] = await Promise.all([client.senders(), client.accountType()]);
    console.log(JSON.stringify({ connected: true, accountType, smsCapableSenderCount: senders.length, messagesSent: 0 }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Twilio connectivity check failed.");
    process.exitCode = 1;
  }
}
