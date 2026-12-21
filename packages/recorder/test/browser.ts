import { type Browser, chromium } from "playwright-core";

/**
 * 録画を確かめるtestは実物のChromiumで動かす。
 * `HARNESSFORCE_TEST_CHROMIUM`があればそのbinaryを、無ければ入っているGoogle Chromeを使う。
 */
export function launchChromium(): Promise<Browser> {
	const executablePath = process.env.HARNESSFORCE_TEST_CHROMIUM;
	return chromium.launch(
		executablePath ? { executablePath } : { channel: "chrome" },
	);
}
