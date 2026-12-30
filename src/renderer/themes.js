import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { oneDark } from '@codemirror/theme-one-dark';

const lightHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#0000ff', fontWeight: '600' },
  { tag: [t.controlKeyword, t.moduleKeyword], color: '#af00db', fontWeight: '600' },
  { tag: [t.definitionKeyword, t.modifier], color: '#0000ff' },
  { tag: t.string, color: '#a31515' },
  { tag: [t.special(t.string), t.regexp], color: '#d16969' },
  { tag: [t.number, t.bool, t.null], color: '#098658' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#008000', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#795e26', fontWeight: '600' },
  { tag: [t.typeName, t.className, t.namespace], color: '#267f99', fontWeight: '600' },
  { tag: [t.propertyName, t.attributeName], color: '#001080' },
  { tag: [t.variableName, t.definition(t.variableName)], color: '#001080' },
  { tag: [t.operator, t.punctuation], color: '#383838' },
  { tag: [t.tagName, t.angleBracket], color: '#800000' },
  { tag: t.meta, color: '#af00db' },
  { tag: [t.heading, t.strong], color: '#000080', fontWeight: 'bold' },
  { tag: t.link, color: '#0563c1', textDecoration: 'underline' },
  { tag: t.invalid, color: '#cd3131' }
]);

const lightEditor = EditorView.theme({
  '&': { backgroundColor: '#ffffff', color: '#24292f', height: '100%' },
  '.cm-gutters': { backgroundColor: '#f6f7f9', color: '#8b949e', borderRight: '1px solid #e5e8ee' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 14px', minWidth: '42px' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 4px' },
  '.cm-activeLineGutter': { backgroundColor: '#eaeef4', color: '#3b4252' },
  '.cm-cursor': { borderLeftColor: '#2c7be5', borderLeftWidth: '2px' },
  '.cm-matchingBracket': { backgroundColor: '#dbeafe', outline: '1px solid #93c5fd' },
  '.cm-foldPlaceholder': { backgroundColor: '#e5e8ee', border: 'none', color: '#57606a' }
}, { dark: false });

const darkEditor = EditorView.theme({
  '&': { backgroundColor: '#1b1f27', color: '#d7dce5', height: '100%' },
  '.cm-gutters': { backgroundColor: '#1b1f27', color: '#667085', borderRight: '1px solid #2a303c' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 14px', minWidth: '42px' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 4px' },
  '.cm-activeLineGutter': { backgroundColor: '#252a35', color: '#b4bccb' },
  '.cm-cursor': { borderLeftColor: '#4f9cf9', borderLeftWidth: '2px' },
  '.cm-matchingBracket': { backgroundColor: 'rgba(79,156,249,.22)', outline: '1px solid rgba(79,156,249,.5)' },
  '.cm-foldPlaceholder': { backgroundColor: '#323846', border: 'none', color: '#a0a8b8' }
}, { dark: true });

export const lightTheme = [lightEditor, syntaxHighlighting(lightHighlight)];
export const darkTheme = [oneDark, darkEditor];
