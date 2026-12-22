import { useLayoutEffect } from "react";
import { useWorkspace } from "@/stores/workspace";
import { en, enPatterns } from "./dictionary";

export type Language = "zh" | "en";

const hasChinese = /[\u4e00-\u9fff]/;

export function translateText(raw: string, language: Language): string {
  if (language !== "en" || !raw || !hasChinese.test(raw)) return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const start = raw.indexOf(trimmed);
  const leading = raw.slice(0, start);
  const trailing = raw.slice(start + trimmed.length);
  const exact = en[trimmed];
  if (exact) return `${leading}${exact}${trailing}`;
  for (const { pattern, replace } of enPatterns) {
    if (!pattern.test(trimmed)) continue;
    const replaced = trimmed.replace(pattern, (...args: unknown[]) =>
      replace(...(args as string[])),
    );
    if (replaced !== trimmed) return `${leading}${replaced}${trailing}`;
  }
  return raw;
}

export function useI18n() {
  const language = useWorkspace((state) => state.language);
  const setLanguage = useWorkspace((state) => state.setLanguage);
  return {
    language,
    setLanguage,
    t: (text: string) => translateText(text, language),
  };
}

const SKIP_TEXT_SELECTOR = [
  "script",
  "style",
  "noscript",
  "pre",
  "code",
  "textarea",
  ".monaco-editor",
  ".xterm",
  ".cm-editor",
  "[contenteditable='true']",
  "[data-i18n-skip]",
].join(",");

const SKIP_ATTRIBUTE_SELECTOR = [
  "script",
  "style",
  "noscript",
  "pre",
  "code",
  ".monaco-editor",
  ".xterm",
  ".cm-editor",
  "[data-i18n-skip]",
].join(",");

const ATTRIBUTES = ["placeholder", "title", "aria-label", "aria-description", "alt"] as const;

/**
 * Translates rendered Chinese text nodes and common attributes while English is
 * active. Text is restored when switching back to Chinese. Editors
 * (Monaco/xterm) and code blocks are skipped so user content is never modified.
 */
export function useI18nDom() {
  const language = useWorkspace((state) => state.language);
  useLayoutEffect(() => {
    document.documentElement.lang = language === "en" ? "en" : "zh-CN";
    if (language !== "en" || typeof document === "undefined" || !document.body) return;
    const originals = new WeakMap<Text, string>();
    const lastTranslated = new WeakMap<Text, string>();
    const trackedTexts = new Set<Text>();
    const attributeOriginals = new Map<Element, Map<string, string>>();
    const attributeLast = new Map<Element, Map<string, string>>();
    const pendingTexts = new Set<Text>();
    const pendingAttributes = new Map<Element, Set<string>>();
    const pendingTrees = new Set<Element>();
    let observer: MutationObserver | null = null;
    let scheduled = false;

    const translateTextNode = (node: Text) => {
      if (node.parentElement?.closest(SKIP_TEXT_SELECTOR)) return;
      const current = node.nodeValue ?? "";
      if (!current) return;
      const last = lastTranslated.get(node);
      if (last === current) return;
      originals.set(node, current);
      const translated = translateText(current, "en");
      if (translated !== current) {
        trackedTexts.add(node);
        lastTranslated.set(node, translated);
        node.nodeValue = translated;
      } else {
        lastTranslated.delete(node);
      }
    };

    const translateAttribute = (element: Element, attribute: string) => {
      if (element.closest(SKIP_ATTRIBUTE_SELECTOR)) return;
      const current = element.getAttribute(attribute);
      if (current == null) return;
      let originalMap = attributeOriginals.get(element);
      let lastMap = attributeLast.get(element);
      if (!originalMap) {
        originalMap = new Map();
        attributeOriginals.set(element, originalMap);
      }
      if (!lastMap) {
        lastMap = new Map();
        attributeLast.set(element, lastMap);
      }
      if (lastMap.get(attribute) === current) return;
      originalMap.set(attribute, current);
      const translated = translateText(current, "en");
      if (translated !== current) {
        lastMap.set(attribute, translated);
        if (current !== translated) element.setAttribute(attribute, translated);
      } else {
        lastMap.delete(attribute);
      }
    };

    const translateTree = (root: Element) => {
      if (!root.closest(SKIP_ATTRIBUTE_SELECTOR)) {
        for (const attribute of ATTRIBUTES) {
          if (root.hasAttribute(attribute)) translateAttribute(root, attribute);
        }
        for (const element of root.querySelectorAll("*")) {
          if (element.closest(SKIP_ATTRIBUTE_SELECTOR)) continue;
          for (const attribute of ATTRIBUTES) {
            if (element.hasAttribute(attribute)) translateAttribute(element, attribute);
          }
        }
      }
      if (root.closest(SKIP_TEXT_SELECTOR)) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        translateTextNode(node as Text);
        node = walker.nextNode();
      }
    };

    const collect = (record: MutationRecord) => {
      if (record.type === "characterData" && record.target.nodeType === Node.TEXT_NODE) {
        pendingTexts.add(record.target as Text);
      } else if (record.type === "attributes") {
        const element = record.target as Element;
        const set = pendingAttributes.get(element) ?? new Set<string>();
        if (record.attributeName) set.add(record.attributeName);
        pendingAttributes.set(element, set);
      } else if (record.type === "childList") {
        for (const added of record.addedNodes) {
          if (added.nodeType === Node.TEXT_NODE) pendingTexts.add(added as Text);
          else if (added.nodeType === Node.ELEMENT_NODE) pendingTrees.add(added as Element);
        }
      }
    };

    const flush = () => {
      scheduled = false;
      pendingTexts.forEach((node) => {
        if (node.isConnected) translateTextNode(node);
      });
      pendingTexts.clear();
      pendingAttributes.forEach((attributes, element) => {
        if (element.isConnected) attributes.forEach((attribute) => translateAttribute(element, attribute));
      });
      pendingAttributes.clear();
      pendingTrees.forEach((element) => {
        if (element.isConnected) translateTree(element);
      });
      pendingTrees.clear();
    };

    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(flush);
    };

    translateTree(document.body);
    observer = new MutationObserver((records) => {
      records.forEach(collect);
      schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRIBUTES],
    });

    return () => {
      observer?.disconnect();
      for (const node of trackedTexts) {
        const original = originals.get(node);
        if (original != null && node.isConnected && node.nodeValue === lastTranslated.get(node)) {
          node.nodeValue = original;
        }
      }
      trackedTexts.clear();
      attributeOriginals.forEach((attributes, element) => {
        attributes.forEach((original, attribute) => {
          if (element.getAttribute(attribute) === attributeLast.get(element)?.get(attribute)) {
            element.setAttribute(attribute, original);
          }
        });
      });
      attributeOriginals.clear();
      attributeLast.clear();
    };
  }, [language]);
}
