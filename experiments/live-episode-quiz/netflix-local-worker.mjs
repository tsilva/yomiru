import "./netflix-worker.mjs";
import { netflixCaptureListener } from "./netflix-capture.mjs";

chrome.runtime.onMessage.addListener(netflixCaptureListener(chrome.runtime.id));
