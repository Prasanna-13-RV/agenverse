// Types for report-text.js, which is shared with the VS Code extension (extensions/vscode).
export type ReportBlock = { type: 'heading'; text: string } | { type: 'paragraph'; text: string } | { type: 'list'; items: string[] };
export type InlinePart = { type: 'bold' | 'code' | 'text'; text: string };
export function parseReport(text: string | null | undefined): ReportBlock[];
export function inlineParts(text: string | null | undefined): InlinePart[];
export function reportOutcome(text: string | null | undefined): string;
export function reportAttention(text: string | null | undefined): string[];
export function formatDuration(ms: number | null | undefined): string;
export function reportFacts(report: unknown): string[];
export function sharePrompt(target: { kind: 'jira' | 'gitlab'; value: string }, mission: { request: string; summary?: string | null }): string;
