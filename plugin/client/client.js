/**
 * dsh-memory-go · Client 面：设置页「记忆系统」四个 tab（灵魂 / 身份 / 关于我 / 记忆）。
 * 形态为 `window.__ModuleLoader__.load({ id, factory })`，只 require react 等平台基线模块；
 * 数据一律走 Host 的 POST /dsh-memory-go/rpc，不 import 任何 node:*。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory-go',
  factory(require) {
    const React = require('react');

    const h = React.createElement;

    /**
     * 取主题令牌。颜色只经它出，不写颜色字面量。
     *
     * @param {string} name 不带 --dsw- 前缀的名字，例如 'alias-label-primary'
     * @returns {string}
     */
    const v = (name) => `var(--dsw-${name})`;

    /**
     * 开关控件：role="switch"，轨道取主填充色，滑块取 switch-thumb 令牌。
     *
     * @param {{checked: boolean, disabled?: boolean, label: string, onChange: (v: boolean) => void}} p
     */
    function Toggle({ checked, disabled, label, onChange }) {
      const [pressed, setPressed] = React.useState(false);
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          disabled: !!disabled,
          onClick: () => onChange(!checked),
          onPointerDown: () => setPressed(true),
          onPointerUp: () => setPressed(false),
          onPointerLeave: () => setPressed(false),
          style: {
            appearance: 'none',
            border: 0,
            padding: 0,
            cursor: disabled ? 'default' : 'pointer',
            width: 36,
            height: 20,
            borderRadius: 10,
            background: checked ? v('alias-button-primary-fill') : v('alias-border-l3'),
            position: 'relative',
            flex: '0 0 auto',
            opacity: disabled ? 0.5 : 1,
            transform: pressed ? 'scale(0.97)' : 'none',
            transition: `background 160ms cubic-bezier(0.22,1,0.36,1), transform 120ms cubic-bezier(0.22,1,0.36,1)`,
          },
        },
        h('span', {
          'aria-hidden': true,
          style: {
            position: 'absolute',
            top: 2,
            left: checked ? 18 : 2,
            width: 16,
            height: 16,
            borderRadius: 8,
            background: v('alias-switch-thumb'),
            transition: `left 160ms cubic-bezier(0.22,1,0.36,1)`,
          },
        }),
      );
    }

    /**
     * 按钮：hover 换表面色、press 缩到 0.98，只动 color / background / transform。
     *
     * 主按钮配色：填充 = button-primary-fill，文字 = label-primary-inverted（随主题翻转）；
     * label-on-color 两套主题恒为白色，不能用于填充上的文字。
     *
     * @param {{variant?: 'primary'|'outline'|'ghost', disabled?: boolean, onClick?: () => void, children: any}} p
     */
    function Btn({ variant = 'primary', disabled, onClick, children }) {
      const [hover, setHover] = React.useState(false);
      const [pressed, setPressed] = React.useState(false);

      const base = {
        appearance: 'none',
        fontFamily: 'inherit',
        fontSize: v('font-xxs-12-font-size'),
        lineHeight: v('font-xxs-12-line-height'),
        padding: '0 14px',
        height: 32,
        boxSizing: 'border-box',
        borderRadius: v('radius-md'),
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        whiteSpace: 'nowrap',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        transform: pressed && !disabled ? 'scale(0.98)' : 'none',
        transition: `background 140ms cubic-bezier(0.22,1,0.36,1), border-color 140ms cubic-bezier(0.22,1,0.36,1), color 140ms cubic-bezier(0.22,1,0.36,1), transform 120ms cubic-bezier(0.22,1,0.36,1)`,
      };

      const skin =
        variant === 'primary'
          ? {
              border: `1px solid ${v('alias-button-primary-fill')}`,
              background: hover && !disabled ? v('alias-button-primary-hover') : v('alias-button-primary-fill'),
              color: v('alias-label-primary-inverted'),
              // 不加内阴影高光：令牌里没有对应的 inset 项，层次靠 hover 换 background 表达。
            }
          : variant === 'outline'
            ? {
                border: `1px solid ${v('alias-border-l2')}`,
                background: hover && !disabled ? v('alias-interactive-bg-hover') : 'transparent',
                color: v('alias-label-primary'),
              }
            : {
                border: '1px solid transparent',
                background: hover && !disabled ? v('alias-interactive-bg-hover') : 'transparent',
                color: v('alias-label-secondary'),
              };

      return h(
        'button',
        {
          type: 'button',
          disabled: !!disabled,
          onClick,
          onPointerEnter: () => setHover(true),
          onPointerLeave: () => {
            setHover(false);
            setPressed(false);
          },
          onPointerDown: () => setPressed(true),
          onPointerUp: () => setPressed(false),
          style: { ...base, ...skin },
        },
        children,
      );
    }

    /** 字典命名空间。 */
    const NS = 'settings.memory';

    /** RPC 端点。 */
    const RPC = '/dsh-memory-go/rpc';

    // ──────────────────────────────────────────────────────────────────────────
    // 文案（zh 为基线；en 由 locale.register 覆盖）
    // ──────────────────────────────────────────────────────────────────────────
    const zh = {
      nav: '记忆系统',
      loading: '读取中…',
      projectLabel: '项目',
      running: '{n} 条记忆 · 上次存档 {age}前',
      empty: '还没有记忆',
      paused: '自动注入已关',
      unavailable: '不可用',
      opFailed: '操作失败',
      toggle: '自动注入',
      debug: '调试',
      tabSoul: '灵魂',
      tabIdentity: '身份',
      tabUser: '关于我',
      tabMemory: '记忆',
      soulHint: '做事底线',
      identityHint: '说话方式',
      userHint: '关于你的人',
      chars: '{n} 字',
      unsaved: '未保存',
      clear: '清空',
      save: '保存',
      l1Label: '分类',
      l2Label: '摘要',
      l3Label: '事实',
      staleLabel: '待改',
      beforeLabel: '原来',
      afterLabel: '后来',
      fState: '进展',
      fDecision: '决定',
      fPitfall: '踩过的坑',
      fPref: '偏好',
      fTech: '技巧',
      forget: '忘掉',
      forgotten: '已忘掉',
      listEmpty: '还没有分类',
      noFacts: '暂无事实',
      newTopic: '+ 新分类',
      editSummary: '改摘要',
      summaryPh: '这一支现在到哪了',
      exportText: '导出',
      snapshot: '存档',
      supTitle: '这条被新的说法取代了',
      keepNew: '保持新的',
      restoreOld: '恢复旧的',
      loadFailed: '读取失败',
      retry: '重试',

      // 「记忆」tab（只读巡检）
      browseTab: '记忆',
      browseLoading: '读取中…',
      browseNoDb: '没有库',
      browseNoData: '没有数据',
      browseTotal: '共 {n} 条',
      browseNewer: '{n} 处变动',
      browseRefresh: '刷新',
      browsePrev: '上一页',
      browseNext: '下一页',
      browseReadonly: '只读',
      groupProject: '项目记忆',
      groupLocal: '本机事实',
      groupOther: '其他记忆',
    };

    const en = {
      nav: 'Memory',
      loading: 'Loading…',
      projectLabel: 'Project',
      running: '{n} memories · last saved {age} ago',
      empty: 'No memories yet',
      paused: 'Auto-inject off',
      unavailable: 'Unavailable',
      opFailed: 'Failed',
      toggle: 'Auto-inject',
      debug: 'Debug',
      tabSoul: 'Soul',
      tabIdentity: 'Identity',
      tabUser: 'About me',
      tabMemory: 'Memory',
      soulHint: 'Ground rules',
      identityHint: 'How it talks',
      userHint: 'About you',
      chars: '{n} chars',
      unsaved: 'Unsaved',
      clear: 'Clear',
      save: 'Save',
      l1Label: 'Topics',
      l2Label: 'Summaries',
      l3Label: 'Facts',
      staleLabel: 'Needs update',
      beforeLabel: 'Before',
      afterLabel: 'After',
      fState: 'Progress',
      fDecision: 'Decision',
      fPitfall: 'Pitfall',
      fPref: 'Preference',
      fTech: 'Technique',
      forget: 'Forget',
      forgotten: 'Forgotten',
      listEmpty: 'No topics yet',
      noFacts: 'No facts yet',
      newTopic: '+ New topic',
      editSummary: 'Edit',
      summaryPh: 'Where this branch stands',
      exportText: 'Export',
      snapshot: 'Snapshot',
      supTitle: 'This was replaced by a newer statement',
      keepNew: 'Keep the new one',
      restoreOld: 'Restore the old one',
      loadFailed: 'Could not load',
      retry: 'Try again',

      // Memory tab (read-only inspection)
      browseTab: 'Memory',
      browseLoading: 'Loading…',
      browseNoDb: 'No database',
      browseNoData: 'No rows',
      browseTotal: '{n} total',
      browseNewer: '{n} changes',
      browseRefresh: 'Refresh',
      browsePrev: 'Previous',
      browseNext: 'Next',
      browseReadonly: 'Read-only',
      groupProject: 'Project memory',
      groupLocal: 'This machine',
      groupOther: 'Other memory',
    };

    /**
     * @param {string} template
     * @param {Record<string, string|number>} [vars]
     * @returns {string}
     */
    function format(template, vars) {
      if (!vars) return template;
      return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 设计令牌：全部取自 DSH 主题（--dsw-alias-* / --dsw-font-* / --dsw-radius-*）。
    // 颜色只经 var() 取令牌，不写字面量：亮暗两套主题靠同名令牌自动切换。
    // ──────────────────────────────────────────────────────────────────────────
    const T = {
      // 背景
      bgBase: 'var(--dsw-alias-bg-base)',
      bgLayer1: 'var(--dsw-alias-bg-layer-1)',
      bgLayer2: 'var(--dsw-alias-bg-layer-2)',
      bgOverlay: 'var(--dsw-alias-bg-overlay)',
      hover: 'var(--dsw-alias-interactive-bg-hover)',
      active: 'var(--dsw-alias-interactive-bg-active)',
      cardFill: 'var(--dsw-alias-card-fill)',
      // 卡片统一用 card-fill：两套主题都有具体值（settings-card-fill 并非两套都有）。
      settingsCardFill: 'var(--dsw-alias-card-fill)',
      // 文字（三级）
      labelPrimary: 'var(--dsw-alias-label-primary)',
      labelSecondary: 'var(--dsw-alias-label-secondary)',
      labelTertiary: 'var(--dsw-alias-label-tertiary)',
      labelDimmed: 'var(--dsw-alias-label-dimmed)',
      caption: 'var(--dsw-alias-label-caption)',
      // 线
      borderL1: 'var(--dsw-alias-border-l1)',
      borderL2: 'var(--dsw-alias-border-l2)',
      borderL3: 'var(--dsw-alias-border-l3)',
      // 强调与语义
      // brand-primary 是最高对比的中性色（不是蓝色）：用于选中态与进度条；要蓝色用 link。
      brand: 'var(--dsw-alias-brand-primary)',
      link: 'var(--dsw-alias-link)',
      /**
       * 导航选中：蓝色实心块。
       *
       * 与 DSH 自己的 ForgeTab 同一配方：92% 的 info 蓝掺一点主文字色压深，
       * 文字用 foreground 令牌（亮色近白、暗色近黑），两套都过 4.5:1。
       */
      selectFill: 'color-mix(in srgb, var(--dsw-alias-button-info-fill) 92%, var(--dsw-alias-label-primary))',
      onSelect: 'var(--dsw-alias-label-primary-foreground)',
      /** 导航选中行（一级）的底：比 hover 深一档。 */
      activeHover: 'var(--dsw-alias-interactive-bg-active)',
      /**
       * 滚动条滑块：拿三级文字的色相掺一半透明。直接用 scrollbar-bg 令牌在亮色
       * 下几乎看不见（neutral-200 on white），掺过之后两套主题都是恰当的灰度。
       */
      scrollThumb: 'color-mix(in srgb, var(--dsw-alias-label-tertiary) 45%, transparent)',
      scrollThumbHover: 'color-mix(in srgb, var(--dsw-alias-label-tertiary) 72%, transparent)',
      /**
       * 主按钮上的文字色：`label-primary-inverted`，随主题翻转（亮色近白、暗色近深灰）。
       * `label-on-color` 两套主题恒为白色，不能用于浅色填充上的文字。
       */
      onFill: 'var(--dsw-alias-label-primary-inverted)',
      onColor: 'var(--dsw-alias-label-on-color)',
      primaryFill: 'var(--dsw-alias-button-primary-fill)',
      primaryHover: 'var(--dsw-alias-button-primary-hover)',
      success: 'var(--dsw-alias-state-success-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      errorSecondary: 'var(--dsw-alias-state-error-secondary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
      /** 待更新标记用的橙色。 */
      warn: 'var(--dsw-alias-state-warn-primary)',
      // 开关（原生控件也要用主题色）
      switchThumb: 'var(--dsw-alias-switch-thumb)',
      // 圆角
      rXs: 'var(--dsw-radius-xs)',
      rSm: 'var(--dsw-radius-sm)',
      rMd: 'var(--dsw-radius-md)',
      rLg: 'var(--dsw-radius-lg)',
      rXl: 'var(--dsw-radius-xl)',
    };

    /** 字号快捷方式：--dsw-font-* 是 font 简写，不能直接给 fontSize 用。 */
    const F = {
      xxs11: 'var(--dsw-font-xxxs-11-font-size)',
      xs12: 'var(--dsw-font-xxs-12-font-size)',
      s13: 'var(--dsw-font-xs-13-font-size)',
      base14: 'var(--dsw-font-s-14-font-size)',
      l20: 'var(--dsw-font-l-20-font-size)',
    };
    const L = {
      xxs11: 'var(--dsw-font-xxxs-11-line-height)',
      xs12: 'var(--dsw-font-xxs-12-line-height)',
      s13: 'var(--dsw-font-xs-13-line-height)',
      base14: 'var(--dsw-font-s-14-line-height)',
    };

    /** 状态点颜色：error=红，loading=极淡灰，off=灰，其余=绿。 */
    function dotColor(state) {
      if (state === 'error') return T.error;
      if (state === 'loading') return T.labelDimmed;
      if (state === 'off') return T.idle;
      return T.success;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 样式表：4px 网格、三段文字色、一处强调、一条缓动曲线；颜色一律经 T 取令牌。
    // ──────────────────────────────────────────────────────────────────────────
    const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

    const S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        minWidth: 0,
        color: T.labelPrimary,
      },

      // 状态行：全页唯一会变色的点 + 一句话 + 右侧开关
      statusRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'nowrap',
        minHeight: 32,
        paddingBottom: 16,
      },
      dot: (state) => ({
        width: 7,
        height: 7,
        borderRadius: 7,
        flex: '0 0 auto',
        background: dotColor(state),
        transition: `background 160ms ${EASE}`,
      }),
      statusText: {
        flex: '1 1 auto',
        minWidth: 0,
        fontSize: F.s13,
        lineHeight: L.s13,
        color: T.labelPrimary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      switchWrap: { display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto' },
      switchLabel: {
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelSecondary,
        userSelect: 'none',
      },

      // tab 条：下划线 2px，hover 只换文字色
      tabs: {
        display: 'flex',
        gap: 24,
        borderBottom: `1px solid ${T.borderL1}`,
        marginBottom: 20,
      },
      tab: (active) => ({
        appearance: 'none',
        border: 0,
        background: 'transparent',
        padding: '0 0 10px',
        marginBottom: -1,
        fontSize: F.s13,
        lineHeight: L.s13,
        fontFamily: 'inherit',
        cursor: 'pointer',
        color: active ? T.labelPrimary : T.labelSecondary,
        borderBottom: `2px solid ${active ? T.brand : 'transparent'}`,
        outlineOffset: 4,
        transition: `color 140ms ${EASE}, border-color 140ms ${EASE}`,
      }),
      // 编辑区
      editor: {
        width: '100%',
        minHeight: 264,
        boxSizing: 'border-box',
        resize: 'vertical',
        border: `1px solid ${T.borderL2}`,
        borderRadius: T.rLg,
        background: T.bgLayer2,
        color: T.labelPrimary,
        padding: '14px 16px',
        fontSize: F.s13,
        lineHeight: 1.7,
        fontFamily: 'inherit',
        outline: 'none',
        transition: `border-color 140ms ${EASE}`,
      },
      editorFoot: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 },
      charCount: {
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelTertiary,
        marginRight: 'auto',
        fontVariantNumeric: 'tabular-nums',
      },

      // 文字按钮（链接感）
      reveal: {
        appearance: 'none',
        border: 0,
        background: 'transparent',
        color: T.link,
        fontSize: F.xs12,
        lineHeight: L.xs12,
        fontFamily: 'inherit',
        cursor: 'pointer',
        padding: '6px 0',
        borderRadius: T.rXs,
        transition: `opacity 140ms ${EASE}`,
      },
      pre: {
        margin: '8px 0 0',
        padding: 12,
        borderRadius: T.rMd,
        background: T.bgLayer2,
        border: `1px solid ${T.borderL1}`,
        color: T.labelSecondary,
        fontSize: F.xxs11,
        lineHeight: 1.7,
        maxHeight: 220,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      },

      // 三个抽屉：只报数字，不画上限
      drawerRow: { display: 'flex', flexWrap: 'wrap', gap: 32, marginBottom: 8 },

      // 项目条：在抽屉上方，标明"这是哪个项目的账"
      projectBar: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        marginBottom: 16,
      },
      projectBarLabel: {
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelSecondary,
        flex: '0 0 auto',
      },
      projectSelect: {
        appearance: 'none',
        fontFamily: 'inherit',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelPrimary,
        background: T.bgLayer2,
        border: `1px solid ${T.borderL2}`,
        borderRadius: T.rMd,
        padding: '6px 28px 6px 10px',
        cursor: 'pointer',
        maxWidth: 320,
        textOverflow: 'ellipsis',
        outline: 'none',
      },
      drawer: { display: 'flex', flexDirection: 'column', gap: 2 },
      drawerLabel: { fontSize: F.xs12, lineHeight: L.xs12, color: T.labelSecondary },
      drawerCount: {
        fontSize: F.l20,
        lineHeight: L.l20,
        color: T.labelPrimary,
        fontVariantNumeric: 'tabular-nums',
      },

      // 筛选：文字 + 下划线，不是 pill
      filters: { display: 'flex', gap: 16, marginBottom: 4, flexWrap: 'wrap' },
      filter: (active) => ({
        appearance: 'none',
        border: 0,
        background: 'transparent',
        padding: '0 0 6px',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        fontFamily: 'inherit',
        cursor: 'pointer',
        color: active ? T.labelPrimary : T.labelSecondary,
        borderBottom: `1px solid ${active ? T.labelPrimary : 'transparent'}`,
        outlineOffset: 4,
        transition: `color 140ms ${EASE}, border-color 140ms ${EASE}`,
      }),

      // 左树右详情：树只有 L1（可折叠）/ L2（叶子）两层，L3 只在右侧列表出现。
      split: { display: 'flex', gap: 24, alignItems: 'flex-start', minHeight: 280 },
      treePanel: {
        flex: '0 0 216px',
        width: 216,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        borderRight: `1px solid ${T.borderL1}`,
        paddingRight: 12,
        minWidth: 0,
      },
      treeEmpty: {
        fontSize: F.xs12,
        lineHeight: 1.7,
        color: T.labelTertiary,
        padding: '8px 0',
      },
      topicRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        appearance: 'none',
        border: 0,
        background: 'transparent',
        fontFamily: 'inherit',
        fontSize: F.s13,
        lineHeight: L.s13,
        color: T.labelPrimary,
        padding: '7px 6px',
        borderRadius: T.rSm,
        cursor: 'pointer',
        textAlign: 'left',
        width: '100%',
        minWidth: 0,
      },
      caret: {
        flex: '0 0 auto',
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.labelTertiary,
        width: 10,
      },
      topicName: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      topicCount: {
        flex: '0 0 auto',
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.caption,
        fontVariantNumeric: 'tabular-nums',
      },
      branchRow: (active) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        appearance: 'none',
        border: 0,
        background: active ? T.active : 'transparent',
        fontFamily: 'inherit',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: active ? T.labelPrimary : T.labelSecondary,
        padding: '6px 6px 6px 22px',
        borderRadius: T.rSm,
        cursor: 'pointer',
        textAlign: 'left',
        width: '100%',
        minWidth: 0,
      }),
      branchName: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      // 待更新标记：橙色点，不动画
      staleDot: {
        flex: '0 0 auto',
        width: 6,
        height: 6,
        borderRadius: 6,
        background: T.warn,
      },

      detail: { flex: '1 1 0%', minWidth: 0, display: 'flex', flexDirection: 'column' },
      detailHead: { display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
      detailTitle: {
        flex: '1 1 0%',
        minWidth: 0,
        fontSize: F.s13,
        lineHeight: 1.6,
        color: T.labelPrimary,
        wordBreak: 'break-word',
      },
      summaryInput: {
        width: '100%',
        boxSizing: 'border-box',
        border: `1px solid ${T.borderL2}`,
        borderRadius: T.rMd,
        background: T.bgLayer2,
        color: T.labelPrimary,
        padding: '9px 10px',
        fontSize: F.xs12,
        lineHeight: 1.6,
        fontFamily: 'inherit',
        outline: 'none',
        marginBottom: 8,
      },
      summaryActions: { display: 'flex', gap: 8, marginBottom: 14 },

      // 记忆清单：一行 = 结论 + 类型 + 多久以前 + 忘掉
      list: { display: 'flex', flexDirection: 'column', borderTop: `1px solid ${T.borderL1}` },
      row: (dim) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        height: 40,
        boxSizing: 'border-box',
        padding: '0 8px 0 4px',
        borderRadius: T.rSm,
        borderBottom: `1px solid ${T.borderL1}`,
        opacity: dim ? 0.4 : 1,
        transition: `opacity 160ms ${EASE}, background 140ms ${EASE}`,
      }),
      claim: {
        flex: '1 1 0%',
        minWidth: 0,
        fontSize: F.s13,
        lineHeight: L.s13,
        color: T.labelPrimary,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      kindTag: {
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.labelTertiary,
        flex: '0 0 68px',
        width: 68,
        whiteSpace: 'nowrap',
      },
      when: {
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.caption,
        flex: '0 0 52px',
        width: 52,
        textAlign: 'right',
        whiteSpace: 'nowrap',
        fontVariantNumeric: 'tabular-nums',
      },
      forgetBtn: {
        appearance: 'none',
        border: '1px solid transparent',
        background: 'transparent',
        color: T.labelSecondary,
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        fontFamily: 'inherit',
        cursor: 'pointer',
        padding: '3px 8px',
        borderRadius: T.rSm,
        flex: '0 0 auto',
        whiteSpace: 'nowrap',
        transition: `color 140ms ${EASE}, border-color 140ms ${EASE}, background 140ms ${EASE}`,
      },

      // 取代审计卡
      card: {
        border: `1px solid ${T.borderL2}`,
        borderRadius: T.rLg,
        padding: '16px 16px 14px',
        marginTop: 20,
        background: T.cardFill,
        color: T.labelPrimary,
      },
      cardTitle: {
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelSecondary,
        marginBottom: 12,
      },
      cardLine: {
        fontSize: F.s13,
        lineHeight: 1.6,
        color: T.labelPrimary,
        display: 'flex',
        gap: 10,
      },
      cardLineLabel: {
        fontSize: F.xxs11,
        lineHeight: 1.6,
        color: T.caption,
        flex: '0 0 32px',
      },
      cardActions: { display: 'flex', gap: 8, marginTop: 14 },

      footer: {
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        marginTop: 20,
        flexWrap: 'wrap',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelTertiary,
      },
      footerActions: { display: 'flex', gap: 16, marginLeft: 'auto', flex: '0 0 auto' },

      error: {
        fontSize: F.xs12,
        lineHeight: 1.6,
        color: T.error,
        marginTop: 12,
        display: 'flex',
        gap: 8,
        alignItems: 'baseline',
      },
      debugPanel: {
        marginTop: 20,
        paddingTop: 16,
        borderTop: `1px solid ${T.borderL1}`,
        fontSize: F.xxs11,
        lineHeight: 1.7,
        color: T.caption,
      },
      debugTitle: {
        fontSize: F.xxs11,
        color: T.labelTertiary,
        marginBottom: 8,
      },
      debugGrid: { display: 'grid', gap: 2 },
      debugRow: { display: 'flex', gap: 12 },
      debugKey: { minWidth: 128, color: T.labelTertiary },
      debugVal: {
        color: T.labelSecondary,
        fontVariantNumeric: 'tabular-nums',
        wordBreak: 'break-all',
      },

      // ── 记忆巡检（只读）────────────────────────────────────────────────
      // 左导航 248 定宽、4px 网格；一级行 32、二级行 28；表头吸顶。
      // 视图外层是 `flex: 1 0 auto; min-height: auto`，所以自己声明
      // data-conversation-composer-overlay，让宿主给这个视图一条定高轨道
      // （Chat / 轨迹 / 统计 tab 都是这么做的），内滚动才有稳定的高度。
      bRoot: {
        display: 'flex',
        flex: '1 1 0%',
        minHeight: 0,
        minWidth: 0,
        height: '100%',
        overflow: 'hidden',
        boxSizing: 'border-box',
        color: T.labelPrimary,
        // 输入框浮在底部，表格别钻到它下面
        paddingBottom: 'calc(var(--dsh-composer-height, 152px) + 8px)',
      },
      bNav: {
        flex: '0 0 248px',
        width: 248,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        padding: '12px 8px 12px 8px',
        borderRight: `1px solid ${T.borderL1}`,
        overflowY: 'auto',
        overflowX: 'hidden',
        boxSizing: 'border-box',
      },
      bGroup: { marginBottom: 8 },
      // 一级导航：中文名，映射到一个库；图标列定宽，标签一行，右侧是展开箭头。
      // 子项被选中时一级不染色——高亮只属于真正被选中的那一行（图一就是这样）。
      bNavRow: (hover) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        appearance: 'none',
        border: 0,
        background: hover ? T.hover : 'transparent',
        fontFamily: 'inherit',
        fontSize: F.s13,
        lineHeight: L.s13,
        color: T.labelPrimary,
        padding: '0 8px',
        height: 32,
        borderRadius: T.rSm,
        cursor: 'pointer',
        textAlign: 'left',
        width: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        transition: `background 140ms ${EASE}`,
        marginBottom: 2,
      }),
      bNavIcon: {
        flex: '0 0 16px',
        width: 16,
        height: 16,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'inherit',
        opacity: 0.85,
      },
      // 二级导航：缩进对齐一级的标签列。选中 = 蓝色实心块（图一那种），
      // 不是中性色——中性填充在暗色下和 hover 分不开。
      bSubRow: (active, hover) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        appearance: 'none',
        border: 0,
        background: active ? T.selectFill : hover ? T.hover : 'transparent',
        fontFamily: 'inherit',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: active ? T.onSelect : T.labelSecondary,
        padding: '0 8px 0 32px',
        height: 28,
        borderRadius: T.rSm,
        cursor: 'pointer',
        textAlign: 'left',
        width: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        transition: `background 140ms ${EASE}, color 140ms ${EASE}`,
      }),
      bNavName: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      bNavCount: {
        flex: '0 0 auto',
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: 'inherit',
        opacity: 0.7,
        fontVariantNumeric: 'tabular-nums',
      },

      bMain: {
        flex: '1 1 auto',
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        padding: '16px 20px 16px',
        boxSizing: 'border-box',
        position: 'relative',
      },
      bHead: {
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minHeight: 28,
        marginBottom: 12,
        flexWrap: 'wrap',
        rowGap: 8,
      },
      bTitle: {
        fontSize: F.s13,
        lineHeight: L.s13,
        color: T.labelPrimary,
        marginRight: 4,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        maxWidth: 240,
      },
      bMeta: {
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.labelTertiary,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        flex: '0 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      },
      // 动作组整体右推，但窄到放不下时自己换到下一行，内部不拆。
      bHeadActions: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        marginLeft: 'auto',
        flex: '0 0 auto',
        flexWrap: 'nowrap',
      },
      bLive: (on) => ({
        width: 6,
        height: 6,
        borderRadius: 6,
        flex: '0 0 auto',
        background: on ? T.success : T.labelDimmed,
        transition: `background 160ms ${EASE}`,
      }),
      bGhostBtn: {
        appearance: 'none',
        border: `1px solid ${T.borderL2}`,
        background: 'transparent',
        color: T.labelSecondary,
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        fontFamily: 'inherit',
        padding: '4px 10px',
        borderRadius: T.rSm,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        transition: `background 140ms ${EASE}, color 140ms ${EASE}, border-color 140ms ${EASE}`,
      },
      bCapsule: {
        appearance: 'none',
        border: `1px solid ${T.borderL2}`,
        background: T.bgOverlay,
        color: T.labelPrimary,
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        fontFamily: 'inherit',
        padding: '3px 10px',
        borderRadius: 12,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        transition: `background 140ms ${EASE}`,
      },

      // 表格容器：自己就是滚动口，两轴内滚，表头吸顶。
      // 圆角与边框落在容器上，表格本身不带框，滚到底也不会出现断角。
      bTableWrap: {
        flex: '1 1 auto',
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        border: `1px solid ${T.borderL1}`,
        borderRadius: T.rMd,
        background: T.bgLayer1,
        position: 'relative',
        overscrollBehavior: 'contain',
      },
      bTable: {
        borderCollapse: 'separate',
        borderSpacing: 0,
        tableLayout: 'fixed',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelPrimary,
      },
      // 表头：深一层的底色 + 一条分隔线，吸在容器顶部。
      bTh: {
        position: 'sticky',
        top: 0,
        zIndex: 1,
        background: T.bgLayer2,
        borderBottom: `1px solid ${T.borderL2}`,
        padding: 0,
        textAlign: 'left',
        fontWeight: 500,
        color: T.labelTertiary,
        userSelect: 'none',
      },
      bThInner: {
        padding: '0 12px',
        height: 36,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
      },
      bThName: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      bHandle: {
        position: 'absolute',
        top: 0,
        right: -4,
        width: 9,
        height: '100%',
        cursor: 'col-resize',
        zIndex: 2,
      },
      // 单元格：行高 36，首列左内边距对齐表头；右侧留一点给截断的省略号。
      bTd: (hover) => ({
        padding: '0 12px',
        height: 36,
        borderBottom: `1px solid ${T.borderL1}`,
        color: T.labelSecondary,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
        fontVariantNumeric: 'tabular-nums',
        background: hover ? T.hover : 'transparent',
        transition: `background 120ms ${EASE}`,
      }),
      bTdMuted: (hover) => ({
        padding: '0 12px',
        height: 36,
        borderBottom: `1px solid ${T.borderL1}`,
        color: T.caption,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
        fontVariantNumeric: 'tabular-nums',
        background: hover ? T.hover : 'transparent',
        transition: `background 120ms ${EASE}`,
      }),
      // 行 hover 只亮背景，不换字色，扫读时字不闪。

      bFoot: {
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minHeight: 36,
        marginTop: 12,
        flex: '0 0 auto',
        fontSize: F.xxs11,
        lineHeight: L.xxs11,
        color: T.labelTertiary,
      },
      bFootText: { fontVariantNumeric: 'tabular-nums' },
      bPager: { display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flex: '0 0 auto' },
      bEmpty: {
        flex: '1 1 auto',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: F.xs12,
        lineHeight: L.xs12,
        color: T.labelTertiary,
        border: `1px solid ${T.borderL1}`,
        borderRadius: T.rMd,
        minHeight: 120,
      },
    };

    // ──────────────────────────────────────────────────────────────────────────
    // 滚动条样式：`::-webkit-scrollbar` 只能写在样式表里，内联 style 表达不了。
    // 注入一个带 data-plugin 属性的 <style>，插件卸载时按属性摘掉。
    // 颜色仍只经令牌，亮暗两套跟着主题走。
    // ──────────────────────────────────────────────────────────────────────────
    const SCROLLBAR_CLASS = 'dsh-memory-scroll';

    /**
     * 滚动条样式表：10px 轨道里 4px 的胶囊滑块，无箭头、无轨道底色，
     * hover / 拖动才加深。颜色取主题自己的 scrollbar 令牌，亮暗两套天然对齐。
     */
    const SCROLLBAR_CSS = `
.${SCROLLBAR_CLASS}::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-track {
  background-color: transparent;
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-thumb {
  background-color: ${T.scrollThumb};
  border-radius: 8px;
  border: 3px solid transparent;
  background-clip: content-box;
  min-height: 32px;
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-thumb:hover {
  background-color: ${T.scrollThumbHover};
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-thumb:active {
  background-color: ${T.scrollThumbHover};
}
.${SCROLLBAR_CLASS}::-webkit-scrollbar-corner {
  background-color: transparent;
}
`;

    /**
     * 注入滚动条样式；返回摘除函数。
     *
     * @param {Document|undefined} doc
     * @returns {() => void}
     */
    function installScrollbarStyle(doc) {
      if (!doc || typeof doc.createElement !== 'function' || !doc.head) return () => {};
      let el;
      try {
        el = doc.createElement('style');
        el.setAttribute('data-plugin', 'dsh-memory-go');
        el.setAttribute('data-scrollbar', 'browse');
        el.textContent = SCROLLBAR_CSS;
        doc.head.appendChild(el);
      } catch {
        // 环境里的 document 不完整：滚动条退回原生样式，功能不受影响
        return () => {};
      }
      return () => {
        try {
          el.remove();
        } catch {
          // 已经随文档卸载
        }
      };
    }

    /**
     * 行内「忘掉」按钮：常驻但轻，hover 才浮出表面色。
     *
     * @param {{forgotten: boolean, label: string, onClick: () => void}} p
     */
    function ForgetButton({ forgotten, label, onClick }) {
      const [hover, setHover] = React.useState(false);
      return h(
        'button',
        {
          type: 'button',
          disabled: forgotten,
          onClick,
          onPointerEnter: () => setHover(true),
          onPointerLeave: () => setHover(false),
          style: {
            ...S.forgetBtn,
            background: hover && !forgotten ? v('alias-interactive-bg-hover') : 'transparent',
            color: hover && !forgotten ? v('alias-label-primary') : v('alias-label-secondary'),
            cursor: forgotten ? 'default' : 'pointer',
          },
        },
        label,
      );
    }

    // ──────────────────────────────────────────────────────────────────────────
    // RPC
    // ──────────────────────────────────────────────────────────────────────────

    /**
     * @param {string} method
     * @param {Record<string, any>} [params]
     * @returns {Promise<any>}
     */
    async function rpc(method, params) {
      const res = await fetch(RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ method, params: params ?? {} }),
      });
      const body = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
      if (!res.ok) throw new Error(body?.message || `HTTP ${res.status}`);
      return body;
    }

    /**
     * 多久以前（人话）。
     * @param {number|null} days
     * @returns {string}
     */
    function ago(days) {
      if (days === null || days === undefined || !Number.isFinite(days)) return '—';
      if (days < 1 / 24) return '刚刚';
      if (days < 1) return `${Math.round(days * 24)} 小时`;
      return `${Math.round(days)} 天`;
    }

    /**
     * @param {string} iso
     * @returns {number} 天数
     */
    function ageOf(iso) {
      const t = Date.parse(iso);
      if (!Number.isFinite(t)) return Number.NaN;
      return (Date.now() - t) / 86_400_000;
    }

    /** kind → 文案键。 */
    const KIND_KEY = {
      state: 'fState',
      decision: 'fDecision',
      pitfall: 'fPitfall',
      pref: 'fPref',
      tech: 'fTech',
    };

    // ──────────────────────────────────────────────────────────────────────────
    // 状态行
    // ──────────────────────────────────────────────────────────────────────────
    /**
     * 状态行：一句状态 + 自动注入开关 + 调试开关。
     *
     * @param {{t: Function, data: any, busy: boolean, onToggle: Function, loading: boolean,
     *          debug: boolean, onToggleDebug: Function}} p
     */
    function StatusRow({ t, data, busy, onToggle, loading, debug, onToggleDebug }) {
      const counts = data?.counts ?? {};
      const total = (counts.project ?? 0) + (counts.global ?? 0) + (counts.local ?? 0);
      // 首次返回前是「未加载」，不能当成空库
      const state = loading ? 'loading' : (data?.state ?? 'error');
      const age = data?.snapshot ? ago(data.snapshot.ageDays) : '';

      let text;
      if (state === 'loading') text = t('loading');
      else if (state === 'error') text = t('unavailable');
      else if (state === 'off') text = t('paused');
      else if (total === 0) text = t('empty');
      else text = format(t('running'), { n: total, age: age || '—' });

      return h(
        'div',
        { style: S.statusRow },
        h('span', { style: S.dot(state), 'aria-hidden': true }),
        h('span', { style: S.statusText, role: 'status' }, text),
        h(
          'span',
          { style: S.switchWrap },
          h(
            'button',
            {
              type: 'button',
              style: S.reveal,
              'aria-expanded': !!debug,
              onClick: () => onToggleDebug(!debug),
            },
            t('debug'),
          ),
          h('span', { style: S.switchLabel }, t('toggle')),
          h(Toggle, {
            checked: state !== 'off',
            disabled: !!busy,
            label: t('toggle'),
            onChange: (next) => onToggle(next),
          }),
        ),
      );
    }

    /**
     * 项目选择器：原生 <select>，键盘可达、无需自绘下拉。
     *
     * @param {{t: Function, workspaces: any[], current: string, onSelect: (v: string) => void}} p
     */
    function ProjectPicker({ t, workspaces, current, onSelect }) {
      return h(
        'select',
        {
          'aria-label': t('projectLabel'),
          value: current || '',
          onChange: (e) => onSelect(e.target.value),
          style: S.projectSelect,
        },
        ...workspaces.map((w) =>
          h(
            'option',
            { key: w.id || w.path, value: w.path },
            w.current ? `${w.title}` : w.title,
          ),
        ),
      );
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Tab 1–3：灵魂 / 身份 / 关于我
    // ──────────────────────────────────────────────────────────────────────────
    function PersonaTab({ t, kind, hint, data, draft, setDraft, onSave, onClear }) {
      const current = draft ?? (data?.personaText?.[kind] ?? '');
      const dirty = draft !== null && draft !== (data?.personaText?.[kind] ?? '');

      return h(
        'div',
        null,
        h('textarea', {
          style: S.editor,
          value: current,
          spellCheck: false,
          placeholder: t(hint),
          'aria-label': t(hint),
          onChange: (e) => setDraft(e.target.value),
        }),
        h(
          'div',
          { style: S.editorFoot },
          h(
            'span',
            { style: S.charCount },
            format(t('chars'), { n: Array.from(current).length }),
            dirty ? ` · ${t('unsaved')}` : '',
          ),
          h(
            'button',
            {
              type: 'button',
              style: { ...S.forgetBtn, padding: '6px 10px', fontSize: 12 },
              disabled: !dirty,
              onClick: () => onClear(),
            },
            t('clear'),
          ),
          h(Btn, { variant: 'primary', disabled: !dirty, onClick: () => onSave(current) }, t('save')),
        ),
      );
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Tab 4：记忆。左树右详情。
    // ──────────────────────────────────────────────────────────────────────────

    /**
     * @param {{claim: string, n?: number}} p
     * @returns {string} 摘要首 N 字（树里只放得下这么点）
     */
    function shortSummary(claim, n = 18) {
      const chars = Array.from(String(claim ?? ''));
      return chars.length <= n ? String(claim ?? '') : `${chars.slice(0, n).join('')}…`;
    }

    function MemoryTab({
      t,
      data,
      facts,
      onForget,
      onExport,
      onSnapshot,
      pair,
      onSupersede,
      forgotten,
      loading,
      project,
      onSelectProject,
      tree,
      treeLoading,
      branch,
      branchLoading,
      selectedBranch,
      onSelectBranch,
      onToggleTopic,
      expanded,
      onCreateTopic,
      onUpdateSummary,
    }) {
      const counts = data?.counts ?? {};
      const layers = data?.layers ?? { l1: 0, l2: 0, l3: 0, stale: 0 };
      // 加载中显示占位符，不把未知计数画成 0
      const showCount = (n) => (loading || treeLoading ? t('loadingShort') : String(n));

      const [summaryDraft, setSummaryDraft] = React.useState(null);
      const [topicDraft, setTopicDraft] = React.useState('');
      const [adding, setAdding] = React.useState(false);

      const branches = tree?.branches ?? [];
      const currentNode = branch?.node ?? null;
      const factsInBranch = Array.isArray(branch?.facts) ? branch.facts : [];
      void facts;

      /**
       * @param {{id: string, claim: string}} b
       * @param {number} i
       */
      const renderTopic = (b, i) => {
        const open = expanded.has(b.id);
        const kids = b.children ?? [];
        return h(
          'div',
          { key: b.id },
          h(
            'button',
            {
              type: 'button',
              style: { ...S.topicRow, background: selectedBranch === b.id ? T.active : 'transparent' },
              onClick: () => onToggleTopic(b.id),
              'aria-expanded': open,
            },
            h('span', { style: S.caret, 'aria-hidden': true }, open ? '▾' : '▸'),
            h('span', { style: S.topicName, title: b.claim }, b.claim),
            h('span', { style: S.topicCount }, String(kids.length)),
          ),
          open
            ? h(
                'div',
                null,
                ...kids.map((c) =>
                  h(
                    'button',
                    {
                      key: c.id,
                      type: 'button',
                      style: S.branchRow(selectedBranch === c.id),
                      onClick: () => onSelectBranch(c.id),
                      title: c.claim,
                    },
                    c.stale ? h('span', { style: S.staleDot, 'aria-hidden': true }) : null,
                    h('span', { style: S.branchName }, shortSummary(c.claim, 14)),
                    h('span', { style: S.topicCount }, String(c.l3_count ?? 0)),
                  ),
                ),
                kids.length === 0
                  ? h('div', { style: { ...S.treeEmpty, paddingLeft: 22 } }, t('noFacts'))
                  : null,
              )
            : null,
        );
        void i;
      };

      return h(
        'div',
        null,
        // 记忆是项目级的：顶部标出当前项目
        project && project.workspaces && project.workspaces.length > 0
          ? h(
              'div',
              { style: S.projectBar },
              h('span', { style: S.projectBarLabel }, t('projectLabel')),
              h(ProjectPicker, {
                t,
                workspaces: project.workspaces,
                current: project.current,
                onSelect: onSelectProject,
              }),
            )
          : null,
        // 四格计数：L1 / L2 / L3 / 待更新
        h(
          'div',
          { style: S.drawerRow },
          h(
            'div',
            { style: S.drawer },
            h('span', { style: S.drawerLabel }, t('l1Label')),
            h('span', { style: S.drawerCount }, showCount(layers.l1 ?? 0)),
          ),
          h(
            'div',
            { style: S.drawer },
            h('span', { style: S.drawerLabel }, t('l2Label')),
            h('span', { style: S.drawerCount }, showCount(layers.l2 ?? 0)),
          ),
          h(
            'div',
            { style: S.drawer },
            h('span', { style: S.drawerLabel }, t('l3Label')),
            h('span', { style: S.drawerCount }, showCount(layers.l3 ?? 0)),
          ),
          h(
            'div',
            { style: S.drawer },
            h('span', { style: S.drawerLabel }, t('staleLabel')),
            h('span', { style: S.drawerCount }, showCount(layers.stale ?? 0)),
          ),
        ),
        // 新建 L1；L2/L3 只能挂在既有枝下
        h(
          'div',
          { style: S.filters },
          h(
            'button',
            {
              type: 'button',
              style: S.filter(adding),
              onClick: () => setAdding(!adding),
            },
            t('newTopic'),
          ),
        ),
        adding
          ? h(
              'div',
              null,
              h('input', {
                style: S.summaryInput,
                value: topicDraft,
                placeholder: t('l1Label'),
                'aria-label': t('newTopic'),
                maxLength: 16,
                onChange: (e) => setTopicDraft(e.target.value),
              }),
              h(
                'div',
                { style: S.summaryActions },
                h(
                  Btn,
                  {
                    variant: 'primary',
                    disabled: topicDraft.trim() === '',
                    onClick: () => {
                      onCreateTopic(topicDraft);
                      setTopicDraft('');
                      setAdding(false);
                    },
                  },
                  t('save'),
                ),
                h(
                  Btn,
                  {
                    variant: 'ghost',
                    onClick: () => {
                      setTopicDraft('');
                      setAdding(false);
                    },
                  },
                  t('clear'),
                ),
              ),
            )
          : null,

        h(
          'div',
          { style: S.split },
          // ── 左：树 ──────────────────────────────────────────────────────
          h(
            'div',
            { style: S.treePanel },
            treeLoading
              ? h('div', { style: S.treeEmpty }, t('loading'))
              : branches.length === 0
                ? h('div', { style: S.treeEmpty }, t('listEmpty'))
                : h('div', null, ...branches.map(renderTopic)),
          ),
          // ── 右：详情 ────────────────────────────────────────────────────
          h(
            'div',
            { style: S.detail },
            !selectedBranch
              ? h('div', { style: S.treeEmpty }, t('noFacts'))
              : branchLoading
                ? h('div', { style: S.treeEmpty }, t('loading'))
                : h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      { style: S.detailHead },
                      h(
                        'span',
                        { style: S.detailTitle },
                        currentNode?.claim ?? '',
                      ),
                      currentNode?.stale
                        ? h('span', { style: S.staleDot, 'aria-label': t('staleLabel') })
                        : null,
                    ),
                    // 改摘要：单行输入并预填旧摘要，保存即以 supersedes 重写
                    summaryDraft === null
                      ? h(
                          'button',
                          {
                            type: 'button',
                            style: S.reveal,
                            onClick: () => setSummaryDraft(currentNode?.claim ?? ''),
                          },
                          t('editSummary'),
                        )
                      : h(
                          'div',
                          null,
                          h('input', {
                            style: S.summaryInput,
                            value: summaryDraft,
                            placeholder: t('summaryPh'),
                            'aria-label': t('editSummary'),
                            onChange: (e) => setSummaryDraft(e.target.value),
                          }),
                          h(
                            'div',
                            { style: S.summaryActions },
                            h(
                              Btn,
                              {
                                variant: 'primary',
                                disabled: summaryDraft.trim() === '',
                                onClick: () => {
                                  onUpdateSummary(selectedBranch, summaryDraft);
                                  setSummaryDraft(null);
                                },
                              },
                              t('save'),
                            ),
                            h(
                              Btn,
                              { variant: 'ghost', onClick: () => setSummaryDraft(null) },
                              t('clear'),
                            ),
                          ),
                        ),
                    // 空枝：灰字「暂无事实」
                    factsInBranch.length === 0
                      ? h('div', { style: S.treeEmpty }, t('noFacts'))
                      : h(
                          'div',
                          { style: S.list },
                          ...factsInBranch.map((f) =>
                            h(
                              'div',
                              { key: f.id, style: S.row(forgotten.has(f.id)) },
                              h('span', { style: S.claim, title: f.claim }, f.claim),
                              h('span', { style: S.kindTag }, t(KIND_KEY[f.kind] ?? 'fAll')),
                              h('span', { style: S.when }, ago(ageOf(f.created_at))),
                              h(ForgetButton, {
                                forgotten: forgotten.has(f.id),
                                onClick: () => onForget(f.id),
                                label: forgotten.has(f.id) ? t('forgotten') : t('forget'),
                              }),
                            ),
                          ),
                        ),
                  ),
          ),
        ),

        pair
          ? h(
              'div',
              { style: S.card },
              h('div', { style: S.cardTitle }, t('supTitle')),
              h(
                'div',
                { style: S.cardLine },
                h('span', { style: S.cardLineLabel }, t('beforeLabel')),
                pair.old?.claim ?? '',
              ),
              h(
                'div',
                { style: S.cardLine },
                h('span', { style: S.cardLineLabel }, t('afterLabel')),
                pair.by?.claim ?? '',
              ),
              h(
                'div',
                { style: S.cardActions },
                h(Btn, { variant: 'outline', onClick: () => onSupersede('keepNew', pair) }, t('keepNew')),
                h(Btn, { variant: 'ghost', onClick: () => onSupersede('restoreOld', pair) }, t('restoreOld')),
              ),
            )
          : null,
        h(
          'div',
          { style: S.footer },
          h(
            'span',
            { style: S.footerActions },
            h('button', { type: 'button', style: S.reveal, onClick: onExport }, t('exportText')),
            h('button', { type: 'button', style: S.reveal, onClick: onSnapshot }, t('snapshot')),
          ),
        ),
      );
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 主体
    // ──────────────────────────────────────────────────────────────────────────
    function MemorySection(props) {
      const t = props.t ?? ((k) => zh[k] ?? k);
      const [tab, setTab] = React.useState('soul');
      const [data, setData] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [draft, setDraft] = React.useState(null);
      const [debug, setDebug] = React.useState(false);
      const [pair, setPair] = React.useState(null);
      const [forgotten, setForgotten] = React.useState(() => new Set());
      // 第一次 RPC 返回前是「未加载」，与「空」区分。
      const [statusLoading, setStatusLoading] = React.useState(true);
      /** 项目选择：{ current, workspaces: [{id,path,title,current}] } */
      const [project, setProject] = React.useState(null);
      // 左树右详情：树只到 L2，L3 按需在右侧取
      const [tree, setTree] = React.useState(null);
      const [treeLoading, setTreeLoading] = React.useState(true);
      const [branch, setBranch] = React.useState(null);
      const [branchLoading, setBranchLoading] = React.useState(false);
      const [selectedBranch, setSelectedBranch] = React.useState('');
      const [expanded, setExpanded] = React.useState(() => new Set());
      const scroller = React.useRef(null);

      const loadProject = React.useCallback(async () => {
        try {
          const out = await rpc('project.list');
          if (out.ok) setProject({ current: out.current, workspaces: out.workspaces ?? [], reason: out.reason });
        } catch {
          // 读不到工作区就不显示选择器，不影响记忆本身
        }
      }, []);

      const load = React.useCallback(async () => {
        try {
          const next = await rpc('status');
          setData(next);
          setError('');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setStatusLoading(false);
        }
      }, []);

      /** 整棵树（L1 → L2），不含 L3。 */
      const loadTree = React.useCallback(async () => {
        setTreeLoading(true);
        try {
          const out = await rpc('tree.list', { scope: 'project' });
          setTree(out);
          // 默认展开第一个分类并选中它的第一支，进页即有内容
          const first = out.branches?.[0];
          if (first) {
            setExpanded((prev) => (prev.size === 0 ? new Set([first.id]) : prev));
            setSelectedBranch((prev) => prev || first.children?.[0]?.id || '');
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setTreeLoading(false);
        }
      }, []);

      /** 某一支下的全部 L3。 */
      const loadBranch = React.useCallback(async (id) => {
        if (!id) {
          setBranch(null);
          return;
        }
        setBranchLoading(true);
        try {
          const out = await rpc('tree.branch', { id, scope: 'project' });
          setBranch(out.ok === false ? null : out);
          if (out.ok === false) setError(out.message || '读取失败');
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBranchLoading(false);
        }
      }, []);

      const loadPair = React.useCallback(async () => {
        try {
          const p = await rpc('supersede.latest');
          setPair(p.pair ?? null);
        } catch {
          // 取代审计卡为非关键路径，读取失败时忽略
        }
      }, []);

      const selectProject = React.useCallback(
        async (pathOrId) => {
          setTreeLoading(true);
          try {
            const out = await rpc('project.select', { path: pathOrId });
            if (!out.ok) setError(t('opFailed'));
            setSelectedBranch('');
            setBranch(null);
            await loadProject();
            await loadTree();
            await load();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setTreeLoading(false);
          }
        },
        [load, loadTree, loadProject],
      );

      React.useEffect(() => {
        void load();
        void loadProject();
      }, [load, loadProject]);

      React.useEffect(() => {
        if (tab === 'memory') {
          void loadTree();
          void loadPair();
        }
      }, [tab, loadTree, loadPair]);

      React.useEffect(() => {
        if (tab === 'memory' && selectedBranch) void loadBranch(selectedBranch);
      }, [tab, selectedBranch, loadBranch]);

      // 切 tab 回到顶部并清空草稿
      React.useEffect(() => {
        if (scroller.current) scroller.current.scrollTop = 0;
        setDraft(null);
      }, [tab]);

      const onToggle = async (next) => {
        setBusy(true);
        try {
          await rpc('setEnabled', { enabled: next });
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          await load();
        } finally {
          setBusy(false);
        }
      };

      const savePersona = async (text) => {
        const key = tab === 'soul' ? 'SOUL' : tab === 'identity' ? 'IDENTITY' : 'USER';
        setBusy(true);
        try {
          await rpc('persona.write', { key, text });
          setDraft(null);
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };

      const clearPersona = async () => {
        const key = tab === 'soul' ? 'SOUL' : tab === 'identity' ? 'IDENTITY' : 'USER';
        setBusy(true);
        try {
          await rpc('persona.write', { key, text: '' });
          setDraft(null);
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };

      const forget = async (id) => {
        try {
          await rpc('facts.forget', { id, reason: '设置页手动忘掉' });
          setForgotten((prev) => new Set(prev).add(id));
          await loadBranch(selectedBranch);
          await loadTree();
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      const supersede = async (choice, currentPair) => {
        try {
          if (choice === 'restoreOld' && currentPair?.old?.id) {
            await rpc('facts.restore', { id: currentPair.old.id });
          }
          setPair(null);
          await loadBranch(selectedBranch);
          await loadTree();
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      /** 建 L1；L2/L3 只能挂在既有枝下。 */
      const createTopic = async (claim) => {
        try {
          const r = await rpc('tree.create', { layer: 'L1', claim });
          if (!r.ok) {
            setError(t('opFailed'));
            return;
          }
          setExpanded((prev) => new Set(prev).add(r.id));
          await loadTree();
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      /** 改摘要 = 以 supersedes 重写一条新 L2。 */
      const updateSummary = async (id, claim) => {
        try {
          const r = await rpc('tree.updateSummary', { id, claim });
          if (!r.ok) {
            setError(t('opFailed'));
            return;
          }
          setSelectedBranch(r.id);
          await loadTree();
          await loadBranch(r.id);
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      const toggleTopic = (id) => {
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      };

      const doExport = async () => {
        try {
          const r = await rpc('export');
          setError(r.ok ? '' : r.message || t('loadFailed'));
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      const doSnapshot = async () => {
        try {
          await rpc('snapshot.now', { label: '设置页存档' });
          await load();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      const isPersonaTab = tab === 'soul' || tab === 'identity' || tab === 'user';
      const hintKey = tab === 'soul' ? 'soulHint' : tab === 'identity' ? 'identityHint' : 'userHint';
      const personaKey = tab === 'soul' ? 'SOUL' : tab === 'identity' ? 'IDENTITY' : 'USER';

      return h(
        'div',
        { style: S.root, ref: scroller },
        h(StatusRow, {
          t,
          data,
          busy,
          onToggle,
          loading: statusLoading,
          debug,
          onToggleDebug: setDebug,
        }),
        h(
          'div',
          { style: S.tabs, role: 'tablist' },
          ...[
            ['soul', 'tabSoul'],
            ['identity', 'tabIdentity'],
            ['user', 'tabUser'],
            ['memory', 'tabMemory'],
          ].map(([id, key]) =>
            h(
              'button',
              {
                key: id,
                type: 'button',
                role: 'tab',
                'aria-selected': tab === id,
                style: S.tab(tab === id),
                onClick: () => setTab(id),
              },
              t(key),
            ),
          ),
        ),
        isPersonaTab
          ? h(PersonaTab, {
              t,
              kind: personaKey,
              hint: hintKey,
              data,
              draft,
              setDraft,
              onSave: savePersona,
              onClear: clearPersona,
            })
          : h(MemoryTab, {
              t,
              data,
              onForget: forget,
              onExport: doExport,
              onSnapshot: doSnapshot,
              pair,
              onSupersede: supersede,
              forgotten,
              loading: statusLoading,
              project,
              onSelectProject: selectProject,
              tree,
              treeLoading,
              branch,
              branchLoading,
              selectedBranch,
              onSelectBranch: setSelectedBranch,
              onToggleTopic: toggleTopic,
              expanded,
              onCreateTopic: createTopic,
              onUpdateSummary: updateSummary,
            }),
        error && !debug
          ? h(
              'div',
              { style: S.error, role: 'alert' },
              t('opFailed'),
              ' ',
              h('button', { type: 'button', style: S.reveal, onClick: () => void load() }, t('retry')),
            )
          : null,
        debug
          ? h(DebugPanel, {
              data,
              project,
              tree,
              branch,
              error,
              onRetry: () => void load(),
              t,
            })
          : null,
      );
    }

    /**
     * 调试视图：底层状态与原始报错，只在「调试」打开时出现。
     *
     * @param {{data: any, project: any, tree: any, branch: any, error: string,
     *          onRetry: Function, t: Function}} p
     */
    function DebugPanel({ data, project, tree, branch, error, onRetry, t }) {
      const layers = data?.layers ?? {};
      const counts = data?.counts ?? {};
      const inject = data?.inject ?? {};
      const rows = [
        ['state', data?.state ?? '—'],
        ['reason', data?.reason ?? '—'],
        ['counts', `${counts.project ?? 0} / ${counts.global ?? 0} / ${counts.local ?? 0}`],
        ['layers', `${layers.l1 ?? 0} / ${layers.l2 ?? 0} / ${layers.l3 ?? 0} / ${layers.stale ?? 0}`],
        ['unclassified', data?.unclassified ?? 0],
        ['inject.memory', `${inject.memoryTokens ?? 0} / ${data?.cap ?? 0}`],
        ['inject.persona', `${inject.personaTokens ?? 0} / ${data?.personaCap ?? '—'}`],
        ['inject.thin', inject.thin === true ? 'yes' : 'no'],
        ['projectRoot', project?.current ?? '—'],
        ['snapshot', data?.snapshot?.ageDays ?? '—'],
        ['tree.branches', tree?.branches?.length ?? '—'],
        ['branch.id', branch?.node?.id ?? '—'],
      ];

      return h(
        'div',
        { style: S.debugPanel },
        h('div', { style: S.debugTitle }, t('debug')),
        h(
          'div',
          { style: S.debugGrid },
          ...rows.map(([k, v]) =>
            h(
              'div',
              { key: k, style: S.debugRow },
              h('span', { style: S.debugKey }, k),
              h('span', { style: S.debugVal }, String(v)),
            ),
          ),
        ),
        error
          ? h('pre', { style: S.pre }, error)
          : null,
        h(
          'button',
          { type: 'button', style: S.reveal, onClick: onRetry },
          t('retry'),
        ),
      );
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 记忆巡检：左导航（库 → 表）+ 只读表格 + 锚点分页 + 变更胶囊
    //
    // 缓存放在模块作用域：conversation.view 切走时组件会卸载，状态不能放组件里。
    // 语义按需求：一张表在整个插件生命周期内只在首次点开时取一次；其余时刻
    // 靠分页区的刷新按钮，或变更事件触发的「同锚点静默重取」（窗口不动）。
    // ──────────────────────────────────────────────────────────────────────────

    /** 变更流端点（SSE）。 */
    const EVENTS = '/dsh-memory-go/events';

    /** 列宽缺省值：够放一个 id，不够放 claim，拖一下就合适。 */
    const COL_W = 168;
    const COL_MIN = 64;
    const COL_MAX = 720;

    /** 窄列：整型、短枚举、时间戳之类；宽列：正文。 */
    const COL_NARROW = 104;
    const COL_WIDE = 280;
    const COL_LABEL = 200;
    const COL_ID = 144;
    const COL_TINY = 88;
    const COL_TIME = 168;
    /** 记忆 id 形如 m-79371e93，比泛型窄列宽一点才不截断。 */
    const ID_NAME = /^(id|fact_id|parent_id|supersedes)$/;
    const TINY_NAME = /^(rowid|pk|stale|used|hits|confidence|n)$/;
    const TIME_NAME = /(^at$|_at$|created_at|verified_at|last_hit_at)/;
    const LABEL_NAME = /^(subject|label|note|op|table|db)$/;
    const NARROW_NAME = /^(scope|kind|status|layer|signal)$/;
    const WIDE_NAME = /(claim|evidence|summary|body|sql|text|tree_hash|head_sha|hint|message)$/;

    /**
     * 按列名与类型猜一个初始列宽，别让 18 列一律等宽摊成三千像素。
     *
     * @param {string} name
     * @param {string} type
     * @returns {number}
     */
    function defaultWidth(name, type) {
      const n = String(name).toLowerCase();
      if (TINY_NAME.test(n)) return COL_TINY;
      if (ID_NAME.test(n)) return COL_ID;
      if (TIME_NAME.test(n)) return COL_TIME;
      if (LABEL_NAME.test(n)) return COL_LABEL;
      if (NARROW_NAME.test(n)) return COL_NARROW;
      if (WIDE_NAME.test(n)) return COL_WIDE;
      if (/int|real|num/i.test(String(type))) return COL_TINY;
      return COL_W;
    }

    const browseCache = {
      /** 上一次见到的库目录；换项目时整份缓存作废。 */
      dir: '',
      /** {ok, groups:[{key, files:[{key,name}]}]} */
      files: null,
      /** db 键 → [{name, rows}] */
      tables: new Map(),
      /** `${db}::${table}` → { data, stack:[anchor...], depth } */
      pages: new Map(),
      /** `${db}::${table}` → number[] 列宽 */
      widths: new Map(),
      /** 正在取表清单的库，防连点重复请求 */
      fetching: new Set(),
    };

    /** 作废整份巡检缓存（换项目时用）。 */
    function resetBrowseCache() {
      browseCache.files = null;
      browseCache.tables.clear();
      browseCache.pages.clear();
      browseCache.widths.clear();
      browseCache.fetching.clear();
    }

    /**
     * 空的巡检数据源。
     *
     * @param {string} key
     * @returns {{data: any, stack: (number|null)[], depth: number}}
     */
    function pageSlot(key) {
      let slot = browseCache.pages.get(key);
      if (!slot) {
        slot = { data: null, stack: [null], depth: 0 };
        browseCache.pages.set(key, slot);
      }
      return slot;
    }

    /**
     * 单元格文本：NULL 走单独的颜色，空串保持空。
     *
     * @param {{v: string|null, t: boolean}|undefined} cellValue
     * @returns {{text: string, isNull: boolean}}
     */
    function cellText(cellValue) {
      if (!cellValue || cellValue.v === null) return { text: 'NULL', isNull: true };
      return { text: cellValue.v, isNull: false };
    }

    /**
     * 一条 SSE 订阅：挂着这个 tab 时连，切走就断。
     *
     * 订阅按会话走——同一条长连接只推本会话所属项目的变更。
     *
     * @param {{sessionId?: string, onEvent: (event: any) => void, onState?: (open: boolean) => void}} p
     * @returns {() => void}
     */
    function subscribeChanges({ sessionId, onEvent, onState }) {
      if (typeof EventSource === 'undefined') {
        if (onState) onState(false);
        return () => {};
      }
      const sid = String(sessionId ?? '');
      const url = sid === '' ? EVENTS : `${EVENTS}?session=${encodeURIComponent(sid)}`;
      let source;
      try {
        source = new EventSource(url);
      } catch {
        if (onState) onState(false);
        return () => {};
      }
      const change = (e) => {
        try {
          onEvent(JSON.parse(e.data));
        } catch {
          // 坏帧忽略
        }
      };
      const open = () => onState && onState(true);
      const shut = () => onState && onState(false);
      source.addEventListener('open', open);
      source.addEventListener('change', change);
      source.addEventListener('error', shut);
      return () => {
        source.removeEventListener('open', open);
        source.removeEventListener('change', change);
        source.removeEventListener('error', shut);
        source.close();
      };
    }

    /**
     * 列宽拖拽手柄：pointer 事件 + 指针捕获，拖动时列实时跟手。
     *
     * @param {{width: number, onWidth: (w: number) => void}} p
     */
    function ColHandle({ width, onWidth }) {
      const [hover, setHover] = React.useState(false);
      const drag = React.useRef({ active: false, x: 0, w: 0 });
      return h('span', {
        role: 'separator',
        'aria-orientation': 'vertical',
        'aria-label': 'resize',
        style: {
          ...S.bHandle,
          background: drag.current.active || hover ? T.borderL3 : 'transparent',
        },
        onPointerEnter: () => setHover(true),
        onPointerLeave: () => setHover(false),
        onPointerDown: (e) => {
          e.preventDefault();
          drag.current = { active: true, x: e.clientX, w: width };
          setHover(true);
          if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId);
        },
        onPointerMove: (e) => {
          const state = drag.current;
          if (!state.active) return;
          const next = Math.max(COL_MIN, Math.min(COL_MAX, state.w + (e.clientX - state.x)));
          onWidth(next);
        },
        onPointerUp: (e) => {
          drag.current.active = false;
          setHover(false);
          if (e.currentTarget.releasePointerCapture) e.currentTarget.releasePointerCapture(e.pointerId);
        },
        onPointerCancel: () => {
          drag.current.active = false;
          setHover(false);
        },
      });
    }

    /**
     * 记忆巡检：整个 tab。
     *
     * 项目由宿主按 sessionId 解析：不传这个字段就落回设置页的默认项目，
     * 于是「在 A 项目的会话里打开 tab，看到的却是 B 项目的库」。
     *
     * props 是 conversation.view 的标准会话注入面：sessionId 由宿主给出。
     *
     * @param {{t?: Function, sessionId?: string}} props
     */
    function BrowseTab(props) {
      const t = props.t ?? ((k) => zh[k] ?? k);
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : '';
      const [files, setFiles] = React.useState(browseCache.files);
      const [error, setError] = React.useState('');
      const [openDbs, setOpenDbs] = React.useState(() => new Set());
      const [sel, setSel] = React.useState(() => ({ db: '', table: '' }));
      /** 当前表的页状态镜像（真身在 browseCache.pages） */
      const [page, setPage] = React.useState(null);
      const [loading, setLoading] = React.useState(false);
      const [pending, setPending] = React.useState(0);
      const [live, setLive] = React.useState(false);
      const [widths, setWidths] = React.useState([]);
      // 表清单是缓存里的 Map，取完要有个东西把组件叫醒
      const [, setTablesTick] = React.useState(0);
      const forceTables = () => setTablesTick((n) => n + 1);
      const selRef = React.useRef(sel);
      selRef.current = sel;
      const pendingTimer = React.useRef(null);

      const keyOf = (db, table) => `${db}::${table}`;

      /** 首次进入：只拉库清单，一行数据都不预取。 */
      React.useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const out = await rpc('browse.databases', { sessionId });
            if (!alive) return;
            if (!out.ok) {
              setError(out.message || t('loadFailed'));
              return;
            }
            if (browseCache.dir !== '' && browseCache.dir !== out.dir) resetBrowseCache();
            browseCache.dir = out.dir;
            browseCache.files = out;
            setFiles(out);
            // 只有一个库时默认展开，少点一次
            const groups = out.groups ?? [];
            if (groups.length === 1 && groups[0].files.length === 1) {
              setOpenDbs(new Set([groups[0].files[0].key]));
            }
          } catch (err) {
            if (alive) setError(err instanceof Error ? err.message : String(err));
          }
        })();
        return () => {
          alive = false;
        };
      }, [sessionId]);

      /** 展开某个库：表清单每库只取一次。 */
      const toggleDb = React.useCallback(
        async (db) => {
          const next = new Set(openDbs);
          if (next.has(db)) {
            next.delete(db);
            setOpenDbs(next);
            return;
          }
          next.add(db);
          setOpenDbs(next);
          if (!browseCache.tables.has(db) && !browseCache.fetching.has(db)) {
            browseCache.fetching.add(db);
            forceTables();
            try {
              const out = await rpc('browse.tables', { db, sessionId });
              if (out.ok) browseCache.tables.set(db, out.tables ?? []);
              else setError(out.message || t('loadFailed'));
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              browseCache.fetching.delete(db);
            }
            forceTables();
          }
        },
        [openDbs, sessionId, t],
      );

      /** 取一页：anchor=null 是最新一页；offset 只给 WITHOUT ROWID 的表兜底。 */
      const fetchPage = React.useCallback(
        async (db, table, anchor, opts = {}) => {
          const key = keyOf(db, table);
          const slot = pageSlot(key);
          const silent = opts.silent === true;
          if (!silent) setLoading(true);
          try {
            const out = await rpc('browse.page', {
              db,
              table,
              sessionId,
              anchor,
              limit: 100,
              offset: opts.offset ?? 0,
            });
            if (!out.ok) {
              if (!silent) setError(out.message || t('loadFailed'));
              return;
            }
            slot.data = out;
            // 迟到的响应不许画到别的表上：只有当前选中的仍是这张表才落画面
            const stillMine = selRef.current.db === db && selRef.current.table === table;
            if (!silent && stillMine) {
              setError('');
              setPending(0);
            }
            if (!stillMine) return;
            setPage({ ...out });
            const w = browseCache.widths.get(key);
            if (!w) {
              const base = [
                ...(out.rowidColumn ? [COL_NARROW] : []),
                ...out.columns.map((c) => defaultWidth(c.name, c.type)),
              ];
              browseCache.widths.set(key, base);
              setWidths(base);
            } else {
              setWidths(w);
            }
          } catch (err) {
            if (!silent) setError(err instanceof Error ? err.message : String(err));
          } finally {
            if (!silent) setLoading(false);
          }
        },
        [sessionId, t],
      );

      /** 选中一张表：首次取数，其余时刻用缓存。 */
      const selectTable = React.useCallback(
        (db, table) => {
          setSel({ db, table });
          const key = keyOf(db, table);
          const slot = pageSlot(key);
          if (slot.data) {
            setPage({ ...slot.data });
            setWidths(browseCache.widths.get(key) ?? []);
            setError('');
            setPending(0);
            return;
          }
          slot.stack = [null];
          slot.depth = 0;
          setWidths([]);
          void fetchPage(db, table, null);
        },
        [fetchPage],
      );

      const onNext = () => {
        const { db, table } = selRef.current;
        if (!db || !table || !page || !page.hasOlder) return;
        const slot = pageSlot(keyOf(db, table));
        if (page.mode === 'offset') {
          slot.depth += 1;
          void fetchPage(db, table, null, { offset: slot.depth * 100 });
          return;
        }
        if (page.nextAnchor === null) return;
        slot.stack = [...slot.stack, page.nextAnchor];
        slot.depth = slot.stack.length - 1;
        void fetchPage(db, table, page.nextAnchor);
      };

      const onPrev = () => {
        const { db, table } = selRef.current;
        if (!db || !table) return;
        const slot = pageSlot(keyOf(db, table));
        if (page && page.mode === 'offset') {
          if (slot.depth <= 0) return;
          slot.depth -= 1;
          void fetchPage(db, table, null, { offset: slot.depth * 100 });
          return;
        }
        if (slot.stack.length <= 1) return;
        slot.stack = slot.stack.slice(0, -1);
        slot.depth = slot.stack.length - 1;
        void fetchPage(db, table, slot.stack[slot.stack.length - 1]);
      };

      /** 刷新：回第一页并重取。 */
      const onRefresh = () => {
        const { db, table } = selRef.current;
        if (!db || !table) return;
        const slot = pageSlot(keyOf(db, table));
        slot.stack = [null];
        slot.depth = 0;
        void fetchPage(db, table, null);
      };

      const setColWidth = (index, width) => {
        const { db, table } = selRef.current;
        if (!db || !table) return;
        const key = keyOf(db, table);
        const next = widths.slice();
        next[index] = width;
        browseCache.widths.set(key, next);
        setWidths(next);
      };

      /** 变更流：同锚点静默重取（窗口不动），新行进胶囊计数。 */
      React.useEffect(() => {
        const stop = subscribeChanges({
          sessionId,
          onState: setLive,
          onEvent: (event) => {
            const { db, table } = selRef.current;
            if (!db || !table) return;
            if (event.db && event.db !== db) return;
            const hit = !event.table || event.table === table || event.table === '';
            if (!hit) return;
            if (event.op === 'insert' || event.op === 'delete') {
              setPending((n) => n + 1);
              return;
            }
            // update / external：用窗口顶行做锚点重取，行位置一格不动
            if (pendingTimer.current) return;
            pendingTimer.current = setTimeout(() => {
              pendingTimer.current = null;
              const slot = pageSlot(keyOf(db, table));
              const top = slot.data?.topAnchor;
              void fetchPage(db, table, top ?? slot.stack[slot.stack.length - 1], { silent: true });
            }, 300);
          },
        });
        return () => {
          if (pendingTimer.current) {
            clearTimeout(pendingTimer.current);
            pendingTimer.current = null;
          }
          stop();
        };
      }, [fetchPage, sessionId]);

      const groups = files?.groups ?? [];
      const columns = page?.columns ?? [];
      const rowidColumn = page?.rowidColumn === true;
      const totalCols = columns.length + (rowidColumn ? 1 : 0);
      const shown = page?.rows?.length ?? 0;
      const depth = page && sel.db && sel.table ? (pageSlot(keyOf(sel.db, sel.table)).depth ?? 0) : 0;
      const firstRow = page && shown > 0 ? depth * 100 + 1 : 0;
      const lastRow = page ? depth * 100 + shown : 0;
      const canPrev = page?.mode === 'offset' ? (page?.offset ?? 0) > 0 : depth > 0;
      const liveOn = live && !!sel.table;
      const tableWidth = widths.reduce((a, b) => a + b, 0);

      return h(
        'div',
        { style: S.bRoot, 'data-conversation-composer-overlay': '' },
        // 左导航：一级是中文名（映射到库），二级是表名
        h(
          'div',
          { style: S.bNav, className: SCROLLBAR_CLASS },
          ...groups.map((group) => {
            const open = group.files.some((file) => openDbs.has(file.key));
            return h(
              'div',
              { key: group.key, style: S.bGroup },
              h(NavRow, {
                open,
                count: navCount(group, browseCache.tables),
                label: groupLabel(t, group.key),
                kind: group.key,
                onToggle: () => {
                  // 一组只有一个库时点一下就是展开/收起那个库
                  const target = group.files[0];
                  if (target) void toggleDb(target.key);
                },
              }),
              open
                ? group.files.flatMap((file) => {
                    const tables = browseCache.tables.get(file.key) ?? [];
                    if (tables.length === 0) {
                      return [h('div', { key: `${file.key}-empty`, style: { ...S.bNavCount, padding: '0 8px 0 32px', opacity: 1 } }, t('browseNoData'))];
                    }
                    return tables.map((tb) =>
                      h(SubNavRow, {
                        key: `${file.key}:${tb.name}`,
                        active: sel.db === file.key && sel.table === tb.name,
                        label: tb.name,
                        count: tb.rows >= 0 ? String(tb.rows) : '—',
                        onSelect: () => selectTable(file.key, tb.name),
                      }),
                    );
                  })
                : null,
            );
          }),
        ),
        // 右侧表格
        h(
          'div',
          { style: S.bMain },
          h(
            'div',
            { style: S.bHead },
            h('span', { style: S.bTitle }, sel.table || t('browseTab')),
            sel.table
              ? h('span', { style: S.bMeta }, format(t('browseTotal'), { n: page?.total ?? 0 }))
              : null,
            h(
              'span',
              { style: S.bHeadActions },
              pending > 0 && sel.table
                ? h(
                    'button',
                    { type: 'button', style: S.bCapsule, onClick: onRefresh, title: t('browseRefresh') },
                    format(t('browseNewer'), { n: pending }),
                  )
                : null,
              h('span', { style: S.bLive(liveOn), 'aria-hidden': true }),
              h('span', { style: S.bMeta }, t('browseReadonly')),
              sel.table
                ? h('button', { type: 'button', style: S.bGhostBtn, onClick: onRefresh }, t('browseRefresh'))
                : null,
            ),
          ),
          !sel.table
            ? h('div', { style: S.bEmpty }, error || t('browseNoDb'))
            : loading
              ? h('div', { style: S.bEmpty }, t('browseLoading'))
              : shown === 0
                ? h('div', { style: S.bEmpty }, t('browseNoData'))
                : h(
                    'div',
                    { style: S.bTableWrap, className: SCROLLBAR_CLASS },
                    h(
                      'table',
                      { style: { ...S.bTable, width: Math.max(tableWidth, 480) } },
                      h(
                        'colgroup',
                        null,
                        ...Array.from({ length: totalCols }, (_, i) =>
                          h('col', { key: i, style: { width: widths[i] ?? COL_W } }),
                        ),
                      ),
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          ...Array.from({ length: totalCols }, (_, i) => {
                            const col = rowidColumn && i === 0 ? { name: 'rowid' } : columns[rowidColumn ? i - 1 : i];
                            const name = String(col?.name ?? '');
                            return h(
                              'th',
                              { key: i, style: S.bTh },
                              h(
                                'div',
                                { style: { ...S.bThInner, position: 'relative' } },
                                h('span', { style: S.bThName, title: name }, name),
                                h(ColHandle, { width: widths[i] ?? COL_W, onWidth: (w) => setColWidth(i, w) }),
                              ),
                            );
                          }),
                        ),
                      ),
                      h(
                        'tbody',
                        null,
                        ...(page?.rows ?? []).map((row, r) =>
                          h(TableRow, {
                            key: r,
                            row,
                            totalCols,
                            index: r,
                          }),
                        ),
                      ),
                    ),
                  ),
          sel.table && shown > 0
            ? h(
                'div',
                { style: S.bFoot },
                h(
                  'span',
                  { style: S.bFootText },
                  page?.mode === 'offset'
                    ? `${(page?.offset ?? 0) + 1}–${(page?.offset ?? 0) + shown} / ${page?.total ?? 0}`
                    : depth === 0
                      ? format(t('browseTotal'), { n: page?.total ?? 0 })
                      : `${firstRow}–${lastRow} / ${page?.total ?? 0}`,
                ),
                h(
                  'span',
                  { style: S.bPager },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...S.bGhostBtn, opacity: canPrev ? 1 : 0.4 },
                      disabled: !canPrev,
                      onClick: onPrev,
                    },
                    t('browsePrev'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      style: { ...S.bGhostBtn, opacity: page?.hasOlder ? 1 : 0.4 },
                      disabled: !page?.hasOlder,
                      onClick: onNext,
                    },
                    t('browseNext'),
                  ),
                ),
              )
            : null,
        ),
      );
    }

    /**
     * 一行数据：hover 只换背景，整行一起亮。
     *
     * @param {{row: {v: string|null, t: boolean}[], totalCols: number, index: number}} p
     */
    function TableRow({ row, totalCols }) {
      const [hover, setHover] = React.useState(false);
      return h(
        'tr',
        {
          onPointerEnter: () => setHover(true),
          onPointerLeave: () => setHover(false),
        },
        ...Array.from({ length: totalCols }, (_, i) => {
          const { text, isNull } = cellText(row[i]);
          return h(
            'td',
            {
              key: i,
              style: isNull ? S.bTdMuted(hover) : S.bTd(hover),
              title: isNull ? '' : text,
            },
            text,
          );
        }),
      );
    }

    /**
     * 一级导航行：图标 + 中文名 + 计数 + 展开箭头，hover 与选中各有底色。
     *
     * @param {{active: boolean, open: boolean, count: string, label: string,
     *          kind: string, onToggle: () => void}} p
     */
    function NavRow({ open, count, label, kind, onToggle }) {
      const [hover, setHover] = React.useState(false);
      return h(
        'button',
        {
          type: 'button',
          style: S.bNavRow(hover),
          'aria-expanded': open,
          onPointerEnter: () => setHover(true),
          onPointerLeave: () => setHover(false),
          onClick: onToggle,
        },
        h('span', { style: S.bNavIcon }, h(NavGlyph, { kind })),
        h('span', { style: S.bNavName }, label),
        count ? h('span', { style: S.bNavCount }, count) : null,
        h('span', { style: { ...S.bNavIcon, opacity: 0.6 } }, h(Caret, { open })),
      );
    }

    /**
     * 二级导航行：表名 + 行数。选中是蓝色实心块。
     *
     * @param {{active: boolean, label: string, count: string, onSelect: () => void}} p
     */
    function SubNavRow({ active, label, count, onSelect }) {
      const [hover, setHover] = React.useState(false);
      return h(
        'button',
        {
          type: 'button',
          style: S.bSubRow(active, hover),
          onPointerEnter: () => setHover(true),
          onPointerLeave: () => setHover(false),
          onClick: onSelect,
        },
        h('span', { style: S.bNavName }, label),
        h('span', { style: S.bNavCount }, count),
      );
    }

    /**
     * 一级导航的中文名。库文件本身不出现——导航上只讲人话。
     *
     * @param {Function} t
     * @param {string} key project / local / other
     * @returns {string}
     */
    function groupLabel(t, key) {
      if (key === 'project') return t('groupProject');
      if (key === 'local') return t('groupLocal');
      return t('groupOther');
    }

    /**
     * 一级导航右侧的计数：该组下所有表的行数之和；没展开过就留空。
     *
     * @param {{files: {key: string}[]}} group
     * @param {Map<string, {name: string, rows: number}[]>} cache
     * @returns {string}
     */
    function navCount(group, cache) {
      let total = 0;
      let known = 0;
      for (const file of group.files) {
        const tables = cache.get(file.key);
        if (!tables) continue;
        known += 1;
        for (const tb of tables) if (tb.rows > 0) total += tb.rows;
      }
      return known === 0 ? '' : String(total);
    }

    /**
     * 一级导航的图标：16px 线性，一种一个，不加颜色。
     *
     * @param {{kind: string}} p
     */
    function NavGlyph({ kind }) {
      const common = {
        viewBox: '0 0 16 16',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      };
      if (kind === 'local') {
        // 本机：一块屏幕
        return h(
          'svg',
          common,
          h('rect', { x: 2, y: 3, width: 12, height: 8.5, rx: 1.5 }),
          h('path', { d: 'M5.5 13.5h5' }),
        );
      }
      if (kind === 'other') {
        // 其他：一叠库
        return h(
          'svg',
          common,
          h('path', { d: 'M2.5 5.5h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z' }),
          h('path', { d: 'M4.5 5.5V3.6a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v1.9' }),
        );
      }
      // 项目记忆：三层树，正好对应 L1/L2/L3
      return h(
        'svg',
        common,
        h('path', { d: 'M8 2.5v3' }),
        h('path', { d: 'M3.5 5.5h9' }),
        h('path', { d: 'M3.5 5.5v2M8 5.5v2M12.5 5.5v2' }),
        h('circle', { cx: 3.5, cy: 9, r: 1.2 }),
        h('circle', { cx: 8, cy: 9, r: 1.2 }),
        h('circle', { cx: 12.5, cy: 9, r: 1.2 }),
      );
    }
    /**
     * 折叠箭头：一个 8px 的三角，选中态跟文字色走。
     *
     * @param {{open: boolean}} p
     */
    function Caret({ open }) {
      return h(
        'svg',
        {
          viewBox: '0 0 8 8',
          width: 8,
          height: 8,
          'aria-hidden': true,
          style: {
            flex: '0 0 auto',
            transform: open ? 'rotate(90deg)' : 'none',
            transition: `transform 140ms ${EASE}`,
          },
        },
        h('path', { d: 'M2 1l4 3-4 3z', fill: 'currentColor' }),
      );
    }

    /**
     * @param {any} ctx
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-memory-go: 文案字典');

      const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (k) => zh[k] ?? k;

      // settings.section 是 list slot；register 返回 disposer，
      // 交给 slots.inject 才会随插件卸载一起摘除。
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'memory-system',
            order: 55,
            locale: NS,
            label: () => t('nav'),
            inject: () => ({ t }),
          },
          MemorySection,
        ),
      );

      // 斜杠菜单的图标：宿主只给六个内置命令硬编码了图标（见 builtin.ts 的
      // BUILTINS 表，靠 definitionId 匹配），第三方命令没有 icon 通道。
      // 用 commandUi.register 补同名 contribution 会在候选合成时直接抛
      // 「collides with a host command」——那是硬失败，不是覆盖。
      // 所以这两个快捷命令在菜单里只有文字，不画图标。

      // 导航图标（可选）：与 section 同 id，插件管理器据此配对。
      if (ctx.slots.inject) {
        try {
          ctx.slots.inject('settings.section.icon', () =>
            ctx.slots.register(
              { name: 'settings.section.icon', id: 'memory-system' },
              () => h(MemoryNavIcon, null),
            ),
          );
        } catch {
          // 可选插槽：不存在时忽略
        }
      }

      // 会话顶部的「记忆」tab：order 20 落在轨迹（10）之后、「更多」（无 order）之前。
      // list slot 的 register 返回 disposer，经 slots.inject 随插件卸载一起摘除。
      if (ctx.slots.inject) {
        // 滚动条样式只能走真样式表；挂在这里，随插件卸载摘掉。
        ctx.effect(
          () => installScrollbarStyle(typeof document === 'undefined' ? undefined : document),
          'dsh-memory-go: 滚动条样式',
        );
        try {
          ctx.slots.inject('conversation.view', () =>
            ctx.slots.register(
              {
                name: 'conversation.view',
                id: 'memory-browse',
                order: 20,
                locale: NS,
                label: () => t('browseTab'),
                inject: () => ({ t }),
              },
              BrowseTab,
            ),
          );
        } catch {
          // 宿主没有这个插槽（旧版 DSH）：只保留设置页
        }
      }
    }

    /** 导航图标：备忘录形状，内联 SVG。 */
    function MemoryNavIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 16,
          height: 16,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M3.5 2.5h8a1.5 1.5 0 0 1 1.5 1.5v9.5H5a1.5 1.5 0 0 1-1.5-1.5z' }),
        h('path', { d: 'M3.5 11.5A1.5 1.5 0 0 1 5 10h8' }),
        h('path', { d: 'M6 5h4.5' }),
        h('path', { d: 'M6 7.5h3' }),
      );
    }

    // 插件对象的 name 由 runner 用包名覆盖，这里只需要 inject 与 apply。
    return { apply, inject: ['slots', 'locale'] };
  },
});
