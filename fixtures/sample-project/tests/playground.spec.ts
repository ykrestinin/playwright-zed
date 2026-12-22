import { test, expect } from '@playwright/test';
import { openShop, products } from './helpers/shop';

// A page to try Pick locator, Highlight locator, Watch and Update snapshots on (no network).
test.describe('playground', () => {
  test.beforeEach(async ({ page }) => {
    await openShop(page);
  });

  test('orders with a name', async ({ page }) => {
    await page.getByLabel('Name').fill('Ada');
    await page.getByRole('checkbox', { name: 'Gift wrap' }).check();
    await page.getByRole('button', { name: 'Order' }).click();
    await expect(page.getByTestId('status')).toHaveText('Ordered for Ada');
  });

  test('has an Add button for every product', async ({ page }) => {
    await expect(page.getByRole('listitem').getByRole('button', { name: 'Add' })).toHaveCount(products.length);
    await expect(page.getByRole('listitem').filter({ hasText: 'Bread' }).getByRole('button')).toBeEnabled();
  });

  test('product list matches the snapshot', async ({ page }) => {
    const names = await page.getByRole('listitem').locator('span').allInnerTexts();
    expect(names.join('\n')).toMatchSnapshot('products.txt');
  });
});
