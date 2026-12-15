#!/usr/bin/env python3
"""Run with ECJ_JAR set (JDK 17+). No Android device, network or APK signing.

Compile the actual PortActivity predicate using java.net.URI's raw URL parts.
This exercises policy, not Android's parser, WebView normalization or intents.
"""
import os
from pathlib import Path
import re
import subprocess
import tempfile

activity = Path(__file__).resolve().parents[1] / "shell/src/dev/fy1/port/PortActivity.java"
src = activity.read_text(encoding="utf-8")
policy = re.search(r"  private static boolean isOfficialViewer\(Uri u\) \{.*?\n  \}", src, re.S)
assert policy, "Cannot locate isOfficialViewer: update test fixture"
assert re.search(r"req\.isForMainFrame\(\)\s*&&\s*req\.hasGesture\(\)\s*&&\s*!req\.isRedirect\(\)\s*&&\s*isOfficialViewer\(u\)", src)

for obsolete in ("class DouyinSearch", "fy1:douyin-room", "type=user", "type=live"):
    assert obsolete not in src, "External search must not remain registered"
for zoom in ("setSupportZoom", "setBuiltInZoomControls", "setDisplayZoomControls"):
    assert f"options.{zoom}(false)" in src

program = r"""
import java.net.URI;

final class ViewerPolicyTest {
  private static final class Uri {
    final URI raw;
    Uri(String url) { raw = URI.create(url); }
    String getScheme() { return raw.getScheme(); }
    String getUserInfo() { return raw.getRawUserInfo(); }
    int getPort() { return raw.getPort(); }
    String getHost() { return raw.getHost(); }
    String getEncodedPath() { return raw.getRawPath(); }
    String getEncodedFragment() { return raw.getRawFragment(); }
    String getEncodedQuery() { return raw.getRawQuery(); }
    String getEncodedAuthority() { return raw.getRawAuthority(); }

  }
""" + policy.group() + "\n" + r"""
  public static void main(String[] args) {
    String base = "https://www.douyin.com/search/", live = "?type=live";
    String search = base + "%E9%87%91%E9%93%B2%E9%93%B2" + live;
    String category = "https://live.douyin.com/categorynew/4_103";
    String[] allowed = {
      "https://live.douyin.com/123456", "https://www.douyu.com/123",
      "https://www.huya.com/abc", "https://live.bilibili.com/456",
      "https://www.twitch.tv/abc", "https://www.youtube.com/watch?v=12345678901"
    };
    String[] denied = {
      search, search.replace("?type=live", "?type=user"), category, category + "_1_159",
      base + live, base + "%20" + live, base + "." + live, base + "%2E%2E" + live,
      base + "../123" + live, base + "test%2F123" + live, base + "a%5Cb" + live,
      base + "%252f" + live, base + "a%0Ab" + live, base + "a%3Fb" + live,
      base + "a".repeat(81) + live, base + "CS2", base + "CS2?type=video", base + "CS2?type=user&x=1",
      search + "#", search + "#live", search + "&extra=1", search + "&type=live",
      search.replace("https:", "http:"), search.replace("www.", "user@www."),
      search.replace(".com/", ".com:443/"), search.replace(".com/", ".com.example/"),
      search.replace("www.", "live."), category + "_1_0", category + "_2_3",
      category + "_1_12345678901", category + "/..", category + "%2F1", category + live,
      category + "#section", category.replace("live.", "u:p@live."),
      "https://live.douyin.com/123?type=live", "https://www.douyin.com/123"
    };
    for (String url : allowed) if (!isOfficialViewer(new Uri(url))) throw new AssertionError("Rejected " + url);
    for (String url : denied) if (isOfficialViewer(new Uri(url))) throw new AssertionError("Allowed " + url);
    System.out.println("Pass (host JVM): " + allowed.length + " allowed room links; "
      + denied.length + " rejected unauthorised and removed search links");
  }
}
"""

with tempfile.TemporaryDirectory() as work:
    source = Path(work) / "ViewerPolicyTest.java"
    source.write_text(program, encoding="utf-8")
    subprocess.run(["java", "-jar", os.environ["ECJ_JAR"], "-17", "-proc:none", "-encoding", "UTF-8",
                    "-d", work, str(source)], check=True)
    subprocess.run(["java", "-cp", work, "ViewerPolicyTest"], check=True)

