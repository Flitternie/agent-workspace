# Ask Gemini Web for a second opinion

In a new desktop agent session, ask “Use request_gemini_web to ask Gemini Web what assumption this paragraph makes.” The agent drafts one question. Check the full text on the card before sharing it. Dismiss it if it includes private details.

* **By hand** — Click **Copy question**, open Gemini Web, choose a model there and send the question. Paste the answer into the card.
* **With the optional bridge** — Choose a Web model on the card. Carbon is the default. Availability depends on your account. Click **Send to Gemini Web**. The app sends just the question to a fresh browser chat. It attaches no files or chat history. You can keep working while it waits.

Read the reply, then click **Return answer** to share it with the original agent or **Dismiss** to discard it. The reply is external information. It cannot approve an action. Browser labels cannot verify the model or its usage limits. Dismissing a request cannot retract a question already sent. If a request times out, check the tab before trying again. There are no automatic retries.

## Optional bridge setup

1. Review the [Gemini Web MCP bridge](https://github.com/sjeon87/gemini-web-mcp) and its browser extension before installing them. The local script runs with your user account's permissions. The extension can access your signed-in Gemini page.
2. Follow the bridge's setup instructions and sign in to Gemini in that browser.
3. Set `AMW_GEMINI_WEB_MCP` in the desktop launch environment to the absolute path of the trusted `packages/backend/dist/mcp-stdio.js` file. Restart the app. Unset it and restart to return to manual mode.
