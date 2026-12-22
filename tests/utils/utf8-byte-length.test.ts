import { createClient, type NostrClient } from "../../src/nip01/client.js";
import {
  createTextNote,
  createDirectMessage,
  createAddressableEvent,
} from "../../src/nip01/event.js";
import { generateKeypair } from "../../src/utils/crypto.js";
import {
  isValidNip46EventContent,
  MAX_CONTENT_SIZE as NIP46_MAX_CONTENT_SIZE,
} from "../../src/nip46/utils/validator.js";
import { SECURITY_LIMITS } from "../../src/utils/security-validator.js";

describe("UTF-8 Byte Length Validation", () => {
  let client: NostrClient;
  let keypair: { privateKey: string; publicKey: string };

  beforeEach(async () => {
    keypair = await generateKeypair();
    client = createClient({ privateKey: keypair.privateKey });
  });

  describe("Content size validation with UTF-8 characters", () => {
    test("ASCII characters count as 1 byte each", async () => {
      const asciiContent = "a".repeat(SECURITY_LIMITS.MAX_CONTENT_SIZE);
      const report = await client.publishTextNote(asciiContent);
      expect(report.ok).toBe(false); // No relays configured, but validation passed
      expect(report.event.content).toBe(asciiContent);
    });

    test("Multi-byte UTF-8 characters are counted correctly", async () => {
      const twoByteChar = "ñ";
      const twoByteContent = twoByteChar.repeat(
        SECURITY_LIMITS.MAX_CONTENT_SIZE / 2,
      );

      const report = await client.publishTextNote(twoByteContent);
      expect(report.ok).toBe(false);

      const tooLongContent = twoByteChar.repeat(
        SECURITY_LIMITS.MAX_CONTENT_SIZE / 2 + 1,
      );
      await expect(client.publishTextNote(tooLongContent)).rejects.toThrow(
        /Content too large: \d+ bytes \(max 100000\)/,
      );
    });

    test("3-byte UTF-8 characters (e.g., Chinese, Japanese) are counted correctly", async () => {
      const threeByteChar = "中";
      const maxChars = Math.floor(SECURITY_LIMITS.MAX_CONTENT_SIZE / 3);
      const threeByteContent = threeByteChar.repeat(maxChars);

      const report = await client.publishTextNote(threeByteContent);
      expect(report.ok).toBe(false);

      const tooLongContent = threeByteChar.repeat(maxChars + 1);
      await expect(client.publishTextNote(tooLongContent)).rejects.toThrow(
        /Content too large: \d+ bytes \(max 100000\)/,
      );
    });

    test("4-byte UTF-8 characters (e.g., emojis) are counted correctly", async () => {
      const fourByteChar = "🚀";
      const maxChars = Math.floor(SECURITY_LIMITS.MAX_CONTENT_SIZE / 4);
      const fourByteContent = fourByteChar.repeat(maxChars);

      const report = await client.publishTextNote(fourByteContent);
      expect(report.ok).toBe(false);

      const tooLongContent = fourByteChar.repeat(maxChars + 1);
      await expect(client.publishTextNote(tooLongContent)).rejects.toThrow(
        /Content too large: \d+ bytes \(max 100000\)/,
      );
    });

    test("Mixed UTF-8 content is validated correctly", async () => {
      const mixedContent =
        "Hello " + // 6 bytes
        "世界 " + // 7 bytes
        "🌍 " + // 5 bytes
        "Ñoño"; // 6 bytes

      const repeatCount = Math.floor(SECURITY_LIMITS.MAX_CONTENT_SIZE / 24);
      const validContent = mixedContent.repeat(repeatCount);

      const report = await client.publishTextNote(validContent);
      expect(report.ok).toBe(false);

      const tooLongContent = mixedContent.repeat(repeatCount + 1);
      await expect(client.publishTextNote(tooLongContent)).rejects.toThrow(
        /Content too large: \d+ bytes \(max 100000\)/,
      );
    });

    test("String length vs byte length discrepancy", async () => {
      const emoji = "🚀";
      const repeatCount = 30000;
      const content = emoji.repeat(repeatCount);

      expect(content.length).toBe(60000);
      expect(new TextEncoder().encode(content).length).toBe(120000);

      await expect(client.publishTextNote(content)).rejects.toThrow(
        /Content too large: 120000 bytes \(max 100000\)/,
      );
    });
  });

  describe("Event creation functions validate UTF-8 byte length", () => {
    test("createTextNote validates UTF-8 byte length", () => {
      const emoji = "🚀";
      const tooLongContent = emoji.repeat(30000); // 120,000 bytes

      expect(() => createTextNote(tooLongContent, keypair.privateKey)).toThrow(
        /Content too large: 120000 bytes \(max 100000\)/,
      );
    });

    test("createDirectMessage validates UTF-8 byte length", async () => {
      const recipientKeypair = await generateKeypair();
      const emoji = "🚀";
      const tooLongContent = emoji.repeat(30000); // 120,000 bytes

      await expect(
        createDirectMessage(
          tooLongContent,
          recipientKeypair.publicKey,
          keypair.privateKey,
        ),
      ).rejects.toThrow(/Content too large: 120000 bytes \(max 100000\)/);
    });

    test("createAddressableEvent validates UTF-8 byte length", () => {
      const emoji = "🚀";
      const tooLongContent = emoji.repeat(30000); // 120,000 bytes

      expect(() =>
        createAddressableEvent(
          30000,
          "test",
          tooLongContent,
          keypair.privateKey,
        ),
      ).toThrow(/Content too large: 120000 bytes \(max 100000\)/);
    });
  });

  describe("NIP-46 validateEventContent with UTF-8", () => {
    test("validates UTF-8 byte length correctly", () => {
      // Create JSON content with UTF-8 characters
      // We need to account for the JSON wrapper overhead
      const smallEvent = {
        kind: 1,
        content: "Hello", // Small content
        created_at: Math.floor(Date.now() / 1000),
        tags: [], // Include tags array as it's expected
      };

      const jsonWrapper = JSON.stringify(smallEvent);
      const wrapperOverhead =
        new TextEncoder().encode(jsonWrapper).length -
        new TextEncoder().encode("Hello").length;

      // Calculate how many emojis we can fit considering JSON overhead
      // NIP-46 has a different limit than the general security limits
      const maxContentBytes = NIP46_MAX_CONTENT_SIZE - wrapperOverhead;
      const emojisToFit = Math.floor(maxContentBytes / 4);

      const event = {
        kind: 1,
        content: "🚀".repeat(emojisToFit),
        created_at: Math.floor(Date.now() / 1000),
        tags: [], // Include tags array as it's expected
      };

      const jsonContent = JSON.stringify(event);

      expect(isValidNip46EventContent(jsonContent)).toBe(true);

      const largeEvent = {
        kind: 1,
        content: "🚀".repeat(emojisToFit + 10),
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
      };

      const tooLargeContent = JSON.stringify(largeEvent);
      expect(isValidNip46EventContent(tooLargeContent)).toBe(false);
    });
  });

  describe("Real-world UTF-8 scenarios", () => {
    test("Japanese text content", async () => {
      const japaneseText = "こんにちは世界！";
      const bytesPerPhrase = new TextEncoder().encode(japaneseText).length;
      const repeatCount = Math.floor(
        SECURITY_LIMITS.MAX_CONTENT_SIZE / bytesPerPhrase,
      );
      const validContent = japaneseText.repeat(repeatCount);

      const report = await client.publishTextNote(validContent);
      expect(report.ok).toBe(false);
    });

    test("Arabic text content", async () => {
      const arabicText = "مرحبا بالعالم";
      const bytesPerPhrase = new TextEncoder().encode(arabicText).length;
      const repeatCount = Math.floor(
        SECURITY_LIMITS.MAX_CONTENT_SIZE / bytesPerPhrase,
      );
      const validContent = arabicText.repeat(repeatCount);

      const report = await client.publishTextNote(validContent);
      expect(report.ok).toBe(false);
    });

    test("Mixed emoji and text content", async () => {
      const socialMediaPost =
        "Great news! 🎉🎊 Check this out: 👀✨ #nostr #decentralized 🚀🌍";
      const bytesPerPost = new TextEncoder().encode(socialMediaPost).length;
      const repeatCount = Math.floor(
        SECURITY_LIMITS.MAX_CONTENT_SIZE / bytesPerPost,
      );
      const validContent = socialMediaPost.repeat(repeatCount);

      const report = await client.publishTextNote(validContent);
      expect(report.ok).toBe(false);
    });
  });
});
