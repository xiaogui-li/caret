import { StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { go } from '@codemirror/lang-go';
import { rust } from '@codemirror/lang-rust';
import { php } from '@codemirror/lang-php';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { csharp, kotlin, scala, objectiveC, dart } from '@codemirror/legacy-modes/mode/clike';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { perl } from '@codemirror/legacy-modes/mode/perl';

const stream = (spec) => StreamLanguage.define(spec);

const LANGUAGE_MAP = {
  javascript: { label: 'JavaScript', ext: () => javascript(), comment: '//' },
  typescript: { label: 'TypeScript', ext: () => javascript({ typescript: true }), comment: '//' },
  jsx: { label: 'JSX', ext: () => javascript({ jsx: true }), comment: '//' },
  tsx: { label: 'TSX', ext: () => javascript({ typescript: true, jsx: true }), comment: '//' },
  python: { label: 'Python', ext: () => python(), comment: '#' },
  html: { label: 'HTML', ext: () => html(), comment: '<!--' },
  css: { label: 'CSS', ext: () => css(), comment: '/*' },
  json: { label: 'JSON', ext: () => json(), comment: '//' },
  markdown: { label: 'Markdown', ext: () => markdown(), comment: '<!--' },
  cpp: { label: 'C/C++', ext: () => cpp(), comment: '//' },
  java: { label: 'Java', ext: () => java(), comment: '//' },
  go: { label: 'Go', ext: () => go(), comment: '//' },
  rust: { label: 'Rust', ext: () => rust(), comment: '//' },
  php: { label: 'PHP', ext: () => php(), comment: '//' },
  sql: { label: 'SQL', ext: () => sql(), comment: '--' },
  xml: { label: 'XML', ext: () => xml(), comment: '<!--' },
  yaml: { label: 'YAML', ext: () => stream(yaml), comment: '#' },
  shell: { label: 'Shell', ext: () => stream(shell), comment: '#' },
  diff: { label: 'Diff', ext: () => stream(diff), comment: '#' },
  toml: { label: 'TOML', ext: () => stream(toml), comment: '#' },
  ini: { label: 'INI / Properties', ext: () => stream(properties), comment: '#' },
  swift: { label: 'Swift', ext: () => stream(swift), comment: '//' },
  ruby: { label: 'Ruby', ext: () => stream(ruby), comment: '#' },
  csharp: { label: 'C#', ext: () => stream(csharp), comment: '//' },
  kotlin: { label: 'Kotlin', ext: () => stream(kotlin), comment: '//' },
  scala: { label: 'Scala', ext: () => stream(scala), comment: '//' },
  objectivec: { label: 'Objective-C', ext: () => stream(objectiveC), comment: '//' },
  dart: { label: 'Dart', ext: () => stream(dart), comment: '//' },
  powershell: { label: 'PowerShell', ext: () => stream(powerShell), comment: '#' },
  dockerfile: { label: 'Dockerfile', ext: () => stream(dockerFile), comment: '#' },
  lua: { label: 'Lua', ext: () => stream(lua), comment: '--' },
  perl: { label: 'Perl', ext: () => stream(perl), comment: '#' },
  text: { label: '纯文本', ext: () => [], comment: null }
};

const EXTENSION_MAP = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript',
  jsx: 'jsx', tsx: 'tsx',
  py: 'python', pyw: 'python',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'css', less: 'css',
  json: 'json', jsonc: 'json',
  md: 'markdown', markdown: 'markdown', mdown: 'markdown', mkd: 'markdown', mkdn: 'markdown',
  mdwn: 'markdown', mdtxt: 'markdown', mdtext: 'markdown',
  c: 'cpp', h: 'cpp', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  java: 'java',
  go: 'go',
  rs: 'rust',
  php: 'php',
  sql: 'sql',
  xml: 'xml', svg: 'xml', plist: 'xml', xsd: 'xml',
  yml: 'yaml', yaml: 'yaml',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', env: 'shell',
  diff: 'diff', patch: 'diff',
  toml: 'toml',
  ini: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', gitignore: 'ini',
  swift: 'swift',
  rb: 'ruby', rake: 'ruby',
  cs: 'csharp',
  kt: 'kotlin', kts: 'kotlin',
  scala: 'scala',
  m: 'objectivec', mm: 'objectivec',
  dart: 'dart',
  ps1: 'powershell',
  dockerfile: 'dockerfile',
  lua: 'lua',
  pl: 'perl', pm: 'perl'
};

export function detectLanguage(fileName) {
  if (!fileName) return 'text';
  const lower = fileName.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  const ext = lower.includes('.') ? lower.split('.').pop() : '';
  return EXTENSION_MAP[ext] || 'text';
}

export function getLanguageInfo(key) {
  return LANGUAGE_MAP[key] || LANGUAGE_MAP.text;
}

export function languageExtension(key) {
  return getLanguageInfo(key).ext();
}

export const LANGUAGE_KEYS = Object.keys(LANGUAGE_MAP);

export const SAMPLE_CODE = {
  javascript: [
    '// JavaScript 示例 — 悬停任意关键字查看详情',
    'const greet = (name) => {',
    '  const message = `Hello, ${name}!`;',
    '  console.log(message);',
    '  return message;',
    '};',
    '',
    'async function main() {',
    '  const items = [1, 2, 3];',
    '  const total = items.reduce((a, b) => a + b, 0);',
    '  return greet(`total = ${total}`);',
    '}'
  ].join('\n'),
  typescript: [
    '// TypeScript 示例',
    'interface User { id: number; name: string }',
    'const users: User[] = [{ id: 1, name: "Alice" }];',
    'export function findUser(id: number): User | undefined {',
    '  return users.find(u => u.id === id);',
    '}'
  ].join('\n'),
  python: [
    '# Python 示例 — 悬停关键字查看详情',
    'class Calculator:',
    '    def __init__(self, base: int = 0):',
    '        self.base = base',
    '',
    '    def add(self, value: int) -> int:',
    '        return self.base + value',
    '',
    'if __name__ == "__main__":',
    '    calc = Calculator(10)',
    '    print(calc.add(32))'
  ].join('\n'),
  html: [
    '<!-- HTML 示例 -->',
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head><meta charset="UTF-8"><title>Demo</title></head>',
    '<body>',
    '  <div class="card">',
    '    <h1>Hello, caret</h1>',
    '    <p>支持语法高亮与悬停提示</p>',
    '  </div>',
    '</body>',
    '</html>'
  ].join('\n'),
  css: [
    '/* CSS 示例 */',
    '.card {',
    '  display: flex;',
    '  flex-direction: column;',
    '  padding: 16px 24px;',
    '  background: #1e222b;',
    '  color: #d7dce5;',
    '  border: 1px solid #323846;',
    '  border-radius: 8px;',
    '}'
  ].join('\n'),
  json: [
    '{',
    '  "name": "caret",',
    '  "version": "1.0.0",',
    '  "platform": "desktop",',
    '  "features": ["tabs", "syntax", "search", "encodings"],',
    '  "enabled": true',
    '}'
  ].join('\n'),
  markdown: [
    '# caret',
    '',
    '轻量、快速的 **桌面端** 文本与代码编辑器。',
    '',
    '- 多标签页与语法高亮',
    '- 查找替换（支持正则）',
    '- [官网示例](https://example.com)'
  ].join('\n'),
  cpp: [
    '// C++ 示例',
    '#include <iostream>',
    '#include <vector>',
    '',
    'int main() {',
    '    std::vector<int> nums = {1, 2, 3};',
    '    for (int n : nums) {',
    '        std::cout << n << std::endl;',
    '    }',
    '    return 0;',
    '}'
  ].join('\n'),
  java: [
    '// Java 示例',
    'public class Hello {',
    '    public static void main(String[] args) {',
    '        String message = "Hello, Java";',
    '        System.out.println(message);',
    '    }',
    '}'
  ].join('\n'),
  go: [
    '// Go 示例',
    'package main',
    '',
    'import "fmt"',
    '',
    'func main() {',
    '    items := []string{"go", "rust", "c"}',
    '    for _, item := range items {',
    '        fmt.Println(item)',
    '    }',
    '}'
  ].join('\n'),
  rust: [
    '// Rust 示例',
    'fn main() {',
    '    let numbers = vec![1, 2, 3];',
    '    let sum: i32 = numbers.iter().sum();',
    '    println!("sum = {}", sum);',
    '}'
  ].join('\n'),
  sql: [
    '-- SQL 示例',
    'SELECT id, name, created_at',
    'FROM users',
    'WHERE active = 1',
    'ORDER BY created_at DESC;',
    '',
    'UPDATE users SET last_login = NOW() WHERE id = 1;'
  ].join('\n'),
  xml: [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<config>',
    '  <editor name="caret">',
    '    <theme>dark</theme>',
    '    <tabSize>4</tabSize>',
    '  </editor>',
    '</config>'
  ].join('\n'),
  yaml: [
    '# YAML 示例',
    'app:',
    '  name: caret',
    '  version: 1.0.0',
    '  features:',
    '    - tabs',
    '    - syntax',
    '    - search',
    '  enabled: true'
  ].join('\n'),
  shell: [
    '#!/bin/bash',
    '# Shell 示例',
    'NAME="caret"',
    'for file in *.txt; do',
    '  echo "Processing $file"',
    'done',
    'echo "Done: $NAME"'
  ].join('\n'),
  php: [
    '<?php',
    '// PHP 示例',
    'function greet(string $name): string {',
    '    return "Hello, " . $name;',
    '}',
    'echo greet("caret");'
  ].join('\n')
};

export const KEYWORD_INFO = {
  // JavaScript / TypeScript / C-like
  function: '声明一个函数',
  const: '声明不可重新赋值的常量',
  let: '声明块级作用域变量',
  var: '声明函数作用域变量',
  class: '定义一个类（CSS 中为类名属性）',
  extends: '继承父类',
  implements: '实现接口（TypeScript）',
  interface: '定义接口类型（TypeScript）',
  import: '导入模块',
  export: '导出模块成员（Shell 中为设置环境变量）',
  return: '从函数返回结果',
  async: '声明异步函数',
  await: '等待 Promise 完成',
  new: '创建对象的实例',
  this: '指向当前对象实例',
  typeof: '返回操作数的数据类型',
  if: '条件分支判断',
  else: '条件不满足时的分支',
  for: '循环语句',
  while: '条件循环语句',
  switch: '多分支选择语句',
  case: 'switch 中的一个分支',
  break: '跳出循环或 switch',
  continue: '跳过本次循环',
  try: '捕获异常的代码块',
  catch: '处理异常的代码块',
  finally: '无论是否异常都会执行',
  throw: '抛出一个异常',
  default: '默认分支或默认值',
  null: '空值',
  undefined: '未定义值',
  true: '布尔真值',
  false: '布尔假值',
  console: '浏览器 / Node.js 控制台对象',
  promise: '表示异步操作最终完成的对象',
  array: '有序集合类型',
  object: '键值集合类型',
  // Python
  def: '定义函数（Python）',
  elif: '否则如果（Python）',
  except: '捕获异常（Python）',
  lambda: '匿名函数（Python）',
  with: '上下文管理器（Python）',
  yield: '生成器返回值（Python）',
  self: '实例自身引用（Python）',
  none: '空值（Python）',
  print: '输出函数（Python）',
  range: '生成整数序列（Python）',
  // C / C++ / Java / Go / Rust
  int: '整型数据类型',
  char: '字符类型',
  float: '单精度浮点类型',
  double: '双精度浮点类型',
  void: '无返回值类型',
  struct: '结构体类型',
  public: '公有访问修饰符',
  private: '私有访问修饰符',
  protected: '受保护访问修饰符',
  static: '静态成员修饰符',
  package: '包声明（Java / Go）',
  func: '定义函数（Go）',
  fn: '定义函数（Rust）',
  mut: '可变绑定（Rust）',
  impl: '为类型实现方法（Rust）',
  trait: '定义特征（Rust）',
  namespace: '命名空间（C++）',
  template: '泛型模板（C++）',
  include: '引入头文件（C / C++）',
  println: '打印并换行（Go / Rust / Kotlin）',
  // HTML / CSS
  div: 'HTML 块级容器元素',
  span: 'HTML 行内元素',
  html: 'HTML 文档根元素',
  head: '文档元信息容器',
  body: '文档主体内容',
  style: '样式定义元素 / 样式属性',
  href: '超链接地址属性',
  display: '控制元素显示方式（CSS）',
  flex: '弹性布局值（CSS）',
  margin: '外边距（CSS）',
  padding: '内边距（CSS）',
  background: '背景样式（CSS）',
  border: '边框样式（CSS）',
  color: '前景色（CSS）',
  // SQL
  select: '查询数据',
  from: '指定数据来源表',
  where: '筛选条件',
  insert: '插入数据',
  update: '更新数据',
  delete: '删除数据',
  join: '连接多张表',
  order: '排序（ORDER BY）',
  group: '分组（GROUP BY）',
  create: '创建数据库对象',
  table: '数据表',
  // Shell
  echo: '输出文本',
  grep: '按模式搜索文本',
  fi: '结束 if 语句（Shell）',
  done: '结束循环（Shell）'
};

export function classifyNodeName(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('comment')) return { key: 'comment', label: '注释' };
  if (n.includes('regexp')) return { key: 'regexp', label: '正则表达式' };
  if (n.includes('string')) return { key: 'string', label: '字符串' };
  if (n.includes('number') || n.includes('integer') || n.includes('float')) return { key: 'number', label: '数字字面量' };
  if (n.includes('keyword')) return { key: 'keyword', label: '关键字' };
  if (n.includes('tagname')) return { key: 'tagName', label: 'HTML / XML 标签' };
  if (n.includes('attribute')) return { key: 'attributeName', label: '属性名' };
  if (n.includes('typename') || n.includes('classname')) return { key: 'typeName', label: '类型 / 类名' };
  if (n.includes('function')) return { key: 'function', label: '函数' };
  if (n.includes('propertyname')) return { key: 'propertyName', label: '属性' };
  if (n.includes('variable') || n.includes('identifier')) return { key: 'variableName', label: '标识符' };
  if (n.includes('operator')) return { key: 'operator', label: '运算符' };
  if (n.includes('bool') || n.includes('atom')) return { key: 'atom', label: '字面量' };
  if (n.includes('heading')) return { key: 'heading', label: '标题' };
  if (n.includes('link')) return { key: 'link', label: '链接' };
  if (n.includes('meta')) return { key: 'meta', label: '元信息' };
  if (n.includes('invalid')) return { key: 'invalid', label: '语法错误' };
  return { key: 'token', label: '词法元素' };
}

export function keywordDescription(word) {
  return KEYWORD_INFO[String(word || '').toLowerCase()] || null;
}
