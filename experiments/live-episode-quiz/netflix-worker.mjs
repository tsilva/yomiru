import * as lindera from "../assets/wasm/lindera_wasm.js";
import { createReadingWindow } from "./reader.mjs";
import { createGlossLookup } from "./io.mjs";
import { netflixDictionaryListener } from "./netflix-dictionary.mjs";
import { netflixCaptureListener } from "./netflix-capture.mjs";
import { createMasteryIdentityLookup } from "./mastery.mjs";
import { netflixChatListener } from "./netflix-chat-worker.mjs";
import { netflixActivityListener } from "./netflix-activity.mjs";
import { chatOrigin } from "./netflix-chat-config.mjs";

const identify = createMasteryIdentityLookup();
const operations = { analyze: createReadingWindow(lindera, undefined, identify), hint: createGlossLookup(identify) };

chrome.runtime.onMessage.addListener(netflixDictionaryListener(chrome.runtime.id, operations));
chrome.runtime.onMessage.addListener(netflixCaptureListener(chrome.runtime.id));
chrome.runtime.onMessage.addListener(netflixActivityListener(chrome.runtime.id));
chrome.runtime.onConnect.addListener(netflixChatListener(chrome.runtime.id, chatOrigin));
