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
    };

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
        ['inject.tokens', `${inject.tokens ?? 0} / ${data?.cap ?? 0}`],
        ['persona.tokens', inject.personaTokens ?? 0],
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
