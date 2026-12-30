// MCP 工具清单：stdio 服务端用于 tools/list，界面用于展示
// 具体执行在渲染进程 src/renderer/mcp-tools.js 中完成（操作真实编辑器窗口中的标签页）

const RUN_ACTIONS = [
  'edit:undo', 'edit:redo', 'edit:selectAll', 'edit:copyAll',
  'edit:duplicateLine', 'edit:deleteLine', 'edit:moveLineUp', 'edit:moveLineDown',
  'edit:toggleComment', 'edit:indent', 'edit:unindent',
  'view:toggleSidebar', 'view:toggleWrap', 'view:toggleTheme', 'view:togglePreview',
  'view:zoomIn', 'view:zoomOut', 'view:zoomReset',
  'view:expandAllTree', 'view:collapseAllTree', 'view:refreshTree'
];

const TOOLS = [
  {
    name: 'get_state',
    title: '获取编辑器状态',
    description: '获取 caret 当前状态：活动标签页、所有已打开标签页（id、名称、路径、语言、编码、行尾、是否未保存、行数、光标行列、选区）、侧边栏已打开的文件夹根目录、主题与可用语言列表。返回 JSON。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true }
  },
  {
    name: 'open_file',
    title: '在编辑器中打开文件',
    description: '在 caret 中打开指定路径的文件（已打开则直接激活该标签页），可选指定编码和跳转行。返回标签页信息、文件内容（超过 20000 字符时截断）与总行数。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件的绝对路径（支持 ~ 开头）' },
        encoding: { type: 'string', description: '强制以指定编码读取，如 UTF-8、GBK、UTF-16LE；省略则自动检测' },
        line: { type: 'integer', minimum: 1, description: '打开后将光标移动到指定行（1 起始）' },
        activate: { type: 'boolean', description: '是否切换为当前活动标签页，默认 true' }
      },
      required: ['path']
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'new_file',
    title: '新建未命名/临时文件',
    description: '在编辑器中新建一个标签页。可指定初始内容、显示名称（用于按扩展名检测语言）和语法高亮语言。未保存前 path 为空，保存时使用 save_file 并提供 path。',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '初始文本内容，默认空' },
        name: { type: 'string', description: '标签页名称，如 notes.md、demo.py；默认「未命名」' },
        language: { type: 'string', description: '语法高亮语言键，如 javascript、python、markdown；省略则按名称自动检测' },
        activate: { type: 'boolean', description: '是否切换为当前活动标签页，默认 true' }
      }
    },
    annotations: { readOnlyHint: false }
  },
  {
    name: 'read_content',
    title: '读取标签页内容',
    description: '读取某个标签页的文本内容，可按行范围读取（行号 1 起始，end_line 包含在结果内）。不传 tab_id 时读取当前活动标签页。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id（来自 get_state / open_file）；省略为当前活动标签页' },
        start_line: { type: 'integer', minimum: 1, description: '起始行（含），默认 1' },
        end_line: { type: 'integer', minimum: 1, description: '结束行（含），默认文件末尾' }
      }
    },
    annotations: { readOnlyHint: true, idempotentHint: true }
  },
  {
    name: 'replace_text',
    title: '查找并替换文本',
    description: '在指定标签页内查找并替换文本，实时更新编辑器内容（不会自动保存到磁盘，需调用 save_file）。支持普通文本、区分大小写、全词匹配与正则表达式，默认替换全部匹配项。返回替换次数。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        search: { type: 'string', description: '要查找的内容（regex=true 时为正则表达式）' },
        replace: { type: 'string', description: '替换后的文本；正则模式下可用 $1、$2 等引用分组' },
        all: { type: 'boolean', description: '是否替换全部匹配项，默认 true；false 只替换第一个' },
        regex: { type: 'boolean', description: '是否将 search 视为正则表达式，默认 false' },
        case_sensitive: { type: 'boolean', description: '是否区分大小写，默认 true' },
        whole_word: { type: 'boolean', description: '是否全词匹配，默认 false' }
      },
      required: ['search', 'replace']
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'replace_lines',
    title: '替换指定行范围',
    description: '用新文本替换标签页中从 start_line 到 end_line（含两端，行号 1 起始）的整行内容。可传 expected_text 做安全校验：仅当这些行的当前内容与 expected_text 完全一致时才替换。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        start_line: { type: 'integer', minimum: 1, description: '起始行（含）' },
        end_line: { type: 'integer', minimum: 1, description: '结束行（含）' },
        text: { type: 'string', description: '替换后的文本（可包含换行，替换范围会被整段替换）' },
        expected_text: { type: 'string', description: '可选：要求被替换范围的当前文本必须等于该值，否则报错不修改' }
      },
      required: ['start_line', 'end_line', 'text']
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'insert_text',
    title: '插入文本',
    description: '在标签页中插入文本：不传 line/column 时追加到文档末尾；传入 line（1 起始）时插入到该行，column（1 起始）指定在该行内的插入位置，column 省略表示行尾。不会自动添加换行符。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        text: { type: 'string', description: '要插入的文本' },
        line: { type: 'integer', minimum: 1, description: '目标行号（1 起始）；省略表示追加到文档末尾' },
        column: { type: 'integer', minimum: 1, description: '目标列（1 起始，在行内插入位置）；省略表示行尾' }
      },
      required: ['text']
    },
    annotations: { readOnlyHint: false }
  },
  {
    name: 'set_selection',
    title: '设置选区',
    description: '在标签页中设置选区或光标位置（行列均为 1 起始）。省略 to_line/to_column 时只定位光标；只指定 to_line 不指定 to_column 时选区延伸到该行行尾；from 与 to 相同则为光标定位。返回选中文本与光标位置。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        from_line: { type: 'integer', minimum: 1, description: '起始行（1 起始）' },
        from_column: { type: 'integer', minimum: 1, description: '起始列（1 起始），默认 1' },
        to_line: { type: 'integer', minimum: 1, description: '结束行（1 起始），默认与起始行相同' },
        to_column: { type: 'integer', minimum: 1, description: '结束列（1 起始），默认与起始列相同' }
      },
      required: ['from_line']
    },
    annotations: { readOnlyHint: false }
  },
  {
    name: 'goto_line',
    title: '跳转到指定行',
    description: '将光标移动到指定行（可选指定列，均为 1 起始）并滚动到可见位置。返回该行文本与光标行列。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        line: { type: 'integer', minimum: 1, description: '目标行号（1 起始）' },
        column: { type: 'integer', minimum: 1, description: '目标列（1 起始），默认 1' }
      },
      required: ['line']
    },
    annotations: { readOnlyHint: false }
  },
  {
    name: 'save_file',
    title: '保存标签页到磁盘',
    description: '将标签页内容按当前编码和行尾格式保存到磁盘。可传 path 另存到新路径（未命名标签页必须提供 path）。返回保存后的标签页信息与字节数。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        path: { type: 'string', description: '另存为的目标绝对路径；不传则保存到标签页现有路径' },
        create_dirs: { type: 'boolean', description: '保存到新路径时是否自动创建不存在的父目录，默认 true' }
      }
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'save_all',
    title: '保存所有已修改标签页',
    description: '保存所有有未保存修改且已有文件路径的标签页。未命名且无路径的标签页会被跳过并在结果中列出。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'close_tab',
    title: '关闭标签页',
    description: '关闭指定标签页（不传 tab_id 则关闭当前活动标签页）。若标签页有未保存修改，必须显式传 save=true（先保存再关闭）或 discard=true（放弃修改关闭），否则返回错误且不关闭。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        save: { type: 'boolean', description: '关闭前先保存，默认 false' },
        discard: { type: 'boolean', description: '放弃未保存修改直接关闭，默认 false' }
      }
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'activate_tab',
    title: '激活标签页',
    description: '将指定 id 的标签页切换为当前活动标签页（在界面中显示）。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id' }
      },
      required: ['tab_id']
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'find',
    title: '在标签页中查找',
    description: '在标签页中查找文本，返回匹配位置列表（标签页 id、行号、列号、匹配文本、所在行文本）。scope 默认为 active（当前活动标签页），可设为 all_tabs 搜索所有已打开标签页，或 tab 配合 tab_id 搜索指定标签页。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '查找内容（regex=true 时为正则表达式）' },
        scope: { type: 'string', enum: ['active', 'tab', 'all_tabs'], description: '搜索范围，默认 active' },
        tab_id: { type: 'integer', description: 'scope=tab 时的标签页 id' },
        regex: { type: 'boolean', description: '是否为正则表达式，默认 false' },
        case_sensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
        whole_word: { type: 'boolean', description: '是否全词匹配，默认 false' },
        max_results: { type: 'integer', minimum: 1, description: '最多返回的匹配数，默认 200' }
      },
      required: ['query']
    },
    annotations: { readOnlyHint: true, idempotentHint: true }
  },
  {
    name: 'find_in_files',
    title: '在文件夹中查找',
    description: '递归搜索某个文件夹下的文本文件（自动跳过 node_modules、.git、隐藏目录、二进制文件和超大文件），返回匹配的文件路径、行号、列号与行文本。path 省略时使用当前文件所在目录或侧边栏第一个根目录。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '查找内容（regex=true 时为正则表达式）' },
        path: { type: 'string', description: '要搜索的文件夹绝对路径；省略则用当前文件所在目录或第一个已打开文件夹' },
        regex: { type: 'boolean', description: '是否为正则表达式，默认 false' },
        case_sensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
        whole_word: { type: 'boolean', description: '是否全词匹配，默认 false' },
        file_glob: { type: 'string', description: '文件名通配符，多个用逗号分隔，如 "*.js,*.ts,*.md"；省略匹配所有文本文件' },
        max_results: { type: 'integer', minimum: 1, description: '最多返回的匹配数，默认 200' },
        max_file_size_kb: { type: 'integer', minimum: 1, description: '单个文件大小上限（KB），默认 1024' }
      },
      required: ['query']
    },
    annotations: { readOnlyHint: true, idempotentHint: true }
  },
  {
    name: 'set_language',
    title: '设置语法高亮语言',
    description: '设置标签页的语法高亮语言（不会插入示例代码）。可用语言键可通过 get_state 的 available_languages 获取，例如 javascript、typescript、python、html、css、json、markdown、cpp、java、go、rust、php、sql、xml、yaml、shell 等；传 auto 表示按文件名自动检测。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        language: { type: 'string', description: '语言键或 auto' }
      },
      required: ['language']
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'set_format',
    title: '设置编码与行尾格式',
    description: '设置标签页下次保存时使用的字符编码和/或行尾格式（不会立即写盘，需调用 save_file）。编码可选：UTF-8、UTF-8 BOM、GB18030、GBK、UTF-16LE、UTF-16BE、Big5、ISO-8859-1、Windows-1252；行尾可选：LF、CRLF、CR。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: '标签页 id；省略为当前活动标签页' },
        encoding: { type: 'string', description: '保存编码' },
        eol: { type: 'string', enum: ['LF', 'CRLF', 'CR'], description: '行尾格式' }
      }
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'add_folder',
    title: '在侧边栏添加文件夹',
    description: '将一个文件夹作为根目录添加到 caret 左侧边栏（支持多个根目录），返回当前所有根目录。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件夹绝对路径（支持 ~ 开头）' }
      },
      required: ['path']
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'list_dir',
    title: '列出目录内容',
    description: '列出指定目录下的文件与子目录（也用于查看侧边栏工作区结构）。可递归并限制深度。path 省略时使用侧边栏第一个根目录或当前文件所在目录。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录绝对路径；省略使用当前工作区目录' },
        recursive: { type: 'boolean', description: '是否递归列出子目录，默认 false' },
        max_depth: { type: 'integer', minimum: 1, description: '递归最大深度，默认 3' },
        include_hidden: { type: 'boolean', description: '是否包含以 . 开头的隐藏文件/目录，默认 false' },
        max_entries: { type: 'integer', minimum: 1, description: '最多返回条目数，默认 1000' }
      }
    },
    annotations: { readOnlyHint: true, idempotentHint: true }
  },
  {
    name: 'create_folder',
    title: '新建文件夹',
    description: '在指定父目录下创建文件夹，name 支持多级路径（如 "src/components/ui"），父目录不存在时自动创建，并同步刷新侧边栏目录树。',
    inputSchema: {
      type: 'object',
      properties: {
        parent: { type: 'string', description: '父目录绝对路径（必须在已打开的工作区内或任意可写目录）' },
        name: { type: 'string', description: '文件夹名称，可包含多级相对路径' }
      },
      required: ['parent', 'name']
    },
    annotations: { readOnlyHint: false }
  },
  {
    name: 'set_preview',
    title: '打开 / 关闭 Markdown 预览',
    description: '控制当前窗口中 Markdown 文档的实时预览面板：mode="split" 左侧编辑右侧预览（默认），mode="only" 仅显示全宽预览，mode="off" 关闭预览；也可用 open=true/false 开关。仅对 Markdown 标签页（.md / .markdown 等，或语言设为 markdown）生效。返回预览状态（open、mode、visible）与字数、行数、标题数统计。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['split', 'only', 'off'], description: '预览模式：split 分栏、only 仅预览、off 关闭；省略时按 open 处理' },
        open: { type: 'boolean', description: '是否打开预览（mode 省略时生效），默认 true' }
      }
    },
    annotations: { readOnlyHint: false, idempotentHint: true }
  },
  {
    name: 'run_action',
    title: '执行编辑器命令',
    description: '在活动标签页上执行 caret 内置编辑/视图命令（不会弹出对话框）。可用命令：' + RUN_ACTIONS.join('、') + '。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: RUN_ACTIONS, description: '命令 id' },
        payload: { type: 'object', description: '可选参数对象' }
      },
      required: ['action']
    },
    annotations: { readOnlyHint: false }
  }
];

const TOOL_NAMES = TOOLS.map(t => t.name);

module.exports = { TOOLS, TOOL_NAMES, RUN_ACTIONS };
