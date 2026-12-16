// Attaches files through the composer, then clicks each document card with
// real mouse input and removes one from the composer.
export default async function drive(window) {
  const page = (script) => window.webContents.executeJavaScript(script)
  const click = async (surface, name, part = 'card') => {
    const point = await page(`window.point(${JSON.stringify(surface)}, ${JSON.stringify(name)}, ${JSON.stringify(part)})`)
    if (!point) return
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point })
    await page('window.frame()')
    window.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    await page('window.frame()')
  }
  await page('window.attach()')
  const cards = await page('window.cards()')
  const layout = await page('window.layout()')
  const clicks = [
    ['thread', 'JYSK_AI_Programme_Proposed_Adoption_Plan_for_2027_final.pdf'],
    ['thread', 'Board deck.pptx'],
    ['thread', 'Legacy.xls'],
    ['thread', 'NOTES.md'],
    ['cloud', 'Q4 plan.xlsx'],
    ['bot', 'Brief.docx'],
    ['composer', 'Plan.pdf'],
    ['composer', 'Budget.csv'],
  ]
  for (const [surface, name] of clicks) await click(surface, name)
  const opened = await page('window.opened()')
  await click('composer', 'Plan.pdf', 'remove')
  const removed = await page('window.cards()').then(({ composer }) => composer['Plan.pdf'])
  return { cards, layout, opened, removed }
}
