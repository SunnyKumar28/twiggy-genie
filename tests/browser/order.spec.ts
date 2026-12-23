import { test, expect } from '@playwright/test';

test('customer signs up, changes quantity, declines, confirms and sees live order updates', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('browser@example.com');
  await page.getByLabel('Password').fill('browser-test-password');
  await page.getByLabel('Delivery address').fill('Bengaluru city centre');
  await page.getByLabel('Default budget').fill('1500');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message Genie' });
  await expect(composer).toBeVisible();
  const seededCart = await page.request.post('/api/cart', { data: { dish_id: 'D0001' } });
  expect(seededCart.ok()).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Remove Mysore Masala Dosa', exact: true }).click();
  await expect(page.locator('aside')).toContainText('Your cart is empty.');
  async function send(text: string) {
    await composer.fill(text);
    await composer.press('Enter');
    await expect(page.getByRole('status')).toHaveCount(0);
  }
  await send('masala dosa');
  await expect(page.getByRole('heading', { name: 'Order preview' })).toBeVisible();
  await send('make it two');
  await expect(page.locator('.checkout')).toContainText('2 ×');
  await page.getByRole('button', { name: 'No', exact: true }).click();
  await expect(page.getByText('Approval declined.')).toBeVisible();
  await page.getByRole('button', { name: 'Review order' }).click();
  await page.getByRole('button', { name: 'Yes, confirm' }).click();
  await expect(page.locator('.tracking')).toContainText('Order placed');
  await expect(page.locator('.tracking')).toContainText('Accepted', { timeout: 14_000 });
  await expect(page.locator('aside')).toContainText('Your cart is empty.');
  await send('Order is placed, so how much time it will take to deliver?');
  await expect(page.getByText(/Order #.*accepted.*minutes? remain/i)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Order preview' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await page.getByRole('link', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  await page.getByRole('link', { name: 'Orders', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your orders' })).toBeVisible();
  await expect(page.locator('.order-card')).toHaveCount(1);
  await expect(page.locator('.order-card')).toContainText(/2 × .*dosa/i);
  await page.reload();
  await expect(page.locator('.order-card')).toContainText(/2 × .*dosa/i);
  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(composer).toBeVisible();
});

test('asking for roti keeps the chicken cards and never opens checkout', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('chicken-browser@example.com');
  await page.getByLabel('Password').fill('browser-test-password');
  await page.getByLabel('Delivery address').fill('Bengaluru city centre');
  await page.getByLabel('Diet').selectOption('nonveg');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message Genie' });
  await composer.fill('spicy chicken dish');
  await composer.press('Enter');
  const cards = page.locator('.choices button');
  await expect(cards.first()).toBeEnabled();
  const original = await cards.allTextContents();
  expect(original.every((dish) => /chicken/i.test(dish))).toBe(true);
  await composer.fill('with roti');
  await composer.press('Enter');
  await expect(page.getByText(/couldn’t find.*roti/i)).toBeVisible();
  await expect(cards).toHaveText(original);
  await expect(page.getByRole('heading', { name: 'Order preview' })).toHaveCount(0);
  await expect(page.getByText('Your cart is empty.')).toBeVisible();
});
