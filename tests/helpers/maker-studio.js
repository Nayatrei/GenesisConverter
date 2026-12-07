async function openStudioTool(page, studio, name) {
    const tool = page.locator(`#tab-${studio} .maker-studio-rail`).getByRole('button', { name, exact: true });
    if (await tool.getAttribute('aria-expanded') !== 'true') await tool.click();
}

module.exports = { openStudioTool };
