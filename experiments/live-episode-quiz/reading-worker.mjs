import { createReadingWindow } from "./reader.mjs";

const read = createReadingWindow();

self.onmessage = async ({ data: { id, texts } }) => {
  try {
    self.postMessage({ id, parts: await read(texts) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
