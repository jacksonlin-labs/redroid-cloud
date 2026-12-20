/// 00 §6: 30 minutes of streaming may grow RSS by at most 50 MB.
const int soakRssGrowthLimitBytes = 50 * 1024 * 1024;

bool soakRssGrowthOk(int startRss, int endRss) {
  return endRss - startRss <= soakRssGrowthLimitBytes;
}
