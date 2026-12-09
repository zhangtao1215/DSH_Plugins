// Client half: a small configuration panel on the bundle's page.
// It reads and writes the archive path through the Host route
// `/bidding-archive/config`, so no extra Remote service is needed.
window.__ModuleLoader__.load({
  id: 'dsh-bidding-archive',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const label = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7280)' }
    const input = {
      flex: 1,
      minWidth: 0,
      padding: '6px 9px',
      borderRadius: 8,
      border: '1px solid var(--dsw-alias-border-l3, #d9dde3)',
      background: 'var(--dsw-alias-bg-layer-1, #fff)',
      color: 'inherit',
      font: 'inherit',
    }
    const button = {
      flex: 'none',
      padding: '6px 14px',
      borderRadius: 8,
      border: '1px solid var(--dsw-alias-border-l3, #d9dde3)',
      background: 'var(--dsw-alias-bg-layer-2, #f3f4f6)',
      color: 'inherit',
      cursor: 'pointer',
      font: 'inherit',
    }

    function ArchiveConfig() {
      const [value, setValue] = React.useState('')
      const [status, setStatus] = React.useState('')
      const [saving, setSaving] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        fetch('/bidding-archive/config')
          .then((response) => response.json())
          .then((data) => {
            if (alive) setValue(data.archiveDir || '')
          })
          .catch(() => {})
        return () => {
          alive = false
        }
      }, [])

      const save = async () => {
        setSaving(true)
        setStatus('保存中…')
        try {
          const response = await fetch('/bidding-archive/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ archiveDir: value }),
          })
          const data = await response.json().catch(() => ({}))
          setStatus(response.ok && data.ok ? '已保存，下次采集生效' : `保存失败：${data.error || response.status}`)
        } catch (error) {
          setStatus(`保存失败：${error.message}`)
        } finally {
          setSaving(false)
        }
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('label', { style: label }, '数据存档路径'),
        h(
          'div',
          { style: { display: 'flex', gap: 8 } },
          h('input', {
            value,
            spellCheck: false,
            placeholder: '/mnt/nas/招标存档 或 ~/bidding-archive',
            onChange: (event) => setValue(event.target.value),
            style: input,
          }),
          h('button', { type: 'button', disabled: saving, onClick: save, style: button }, saving ? '保存中' : '保存'),
        ),
        h('span', { style: { ...label, lineHeight: 1.6 } }, status || '每次运行会在该目录下新建 run-<时间戳>/；留空则用 ~/bidding-archive。'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-bidding-archive', id: 'bidding-archive-config' },
            ArchiveConfig,
          ),
        )
      },
    }
  },
})
