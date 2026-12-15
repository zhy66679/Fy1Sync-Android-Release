#!/usr/bin/env python3
"""Host JVM regression for the real PortActivity bar policy (set ECJ_JAR).

The fake Android window records requests and emulates insets, not OS rendering.
"""
import os
from pathlib import Path
import re
import subprocess
import tempfile

activity = Path(__file__).resolve().parents[1] / "shell/src/dev/fy1/port/PortActivity.java"
src = activity.read_text(encoding="utf-8")
policy = re.search(r"  private void updateSystemBars\(boolean refocused\)\{.*?\n  \}", src, re.S)
padding = re.search(r"int paddingTypes=.*?view\.setPadding\(.*?\);", src, re.S)
assert policy and padding, "Update window test to match PortActivity"
assert "@JavascriptInterface public void setPlayerVisible(boolean visible)" in src
for hook in ("onStart", "onStop", "onConfigurationChanged", "onMultiWindowModeChanged",
             "onWindowFocusChanged", "onShowCustomView", "leaveFull", "setPlayerVisible"):
    assert re.search(r"void " + hook + r"\([^)]*\)\{[^\n]*\n[^@]*?updateSystemBars\(", src), hook

program = r"""
final class PlayerWindowTest {
  static class Build { static class VERSION { static int SDK_INT; } }
  static class Configuration { static final int ORIENTATION_LANDSCAPE=2; int orientation=1; }
  static class WindowInsets { static class Type {
    static int statusBars(){return 1;} static int navigationBars(){return 2;}
    static int systemBars(){return 7;} static int captionBar(){return 4;}
    static int displayCutout(){return 8;} static int ime(){return 16;}
  }}
  static class WindowInsetsController {
    static final int BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE=2;
    int behavior=1, calls=0; boolean hidden;
    int getSystemBarsBehavior(){return behavior;}
    void setSystemBarsBehavior(int value){behavior=value;}
    void hide(int types){check(types==3);hidden=true;calls++;}
    void show(int types){check(types==3);hidden=false;calls++;}
  }
  static class View {
    static final int SYSTEM_UI_FLAG_FULLSCREEN=1,SYSTEM_UI_FLAG_HIDE_NAVIGATION=2,
      SYSTEM_UI_FLAG_IMMERSIVE_STICKY=4;
    WindowInsetsController controller=new WindowInsetsController();
    int flags=32, changes;
    int getSystemUiVisibility(){return flags;}
    void setSystemUiVisibility(int value){flags=value;}
    WindowInsetsController getWindowInsetsController(){return controller;}
    void requestApplyInsets(){changes++;}
    int[] result;
    void setPadding(int l,int t,int r,int b){result=new int[]{l,t,r,b};}
  }
  static class Insets {
    int left, top, right, bottom;
    Insets getInsets(int type){
      Insets safe=new Insets();
      if((type&1)!=0)safe.top=113;
      if((type&2)!=0)safe.bottom=47;
      if((type&4)!=0)safe.top=Math.max(safe.top,top);
      if((type&8)!=0){safe.left=left; safe.right=right;}
      if((type&16)!=0)safe.bottom=bottom;
      return safe;
    }
  }
  View root=new View();
  View getDecorView(){return root;}
  PlayerWindowTest getWindow(){return this;}
  PlayerWindowTest getResources(){return this;}
  Configuration config=new Configuration();
  Configuration getConfiguration(){return config;}
  boolean multi, started, closed, playerVisible, immersiveBars;
  View full; int windowedSystemUi;
  boolean isInMultiWindowMode(){return multi;}
  void expectInsets(int l,int caption,int r,int keyboard,int expectedTop,int expectedBottom){
    View view=root; Insets insets=new Insets();
    insets.left=l;insets.right=r;insets.top=caption;insets.bottom=keyboard;
""" + padding.group() + r"""
    check(java.util.Arrays.equals(view.result,new int[]{l,expectedTop,r,expectedBottom}));
  }
""" + policy.group() + r"""
  static int assertions;
  static void check(boolean ok){assertions++;if(!ok)throw new AssertionError("assertion "+assertions);}
  void state(boolean expected){
    updateSystemBars(false);
    check(immersiveBars==expected);
    if(Build.VERSION.SDK_INT>=30){
      check(root.controller.hidden==expected);
      check(root.controller.behavior==(expected?2:1));
    }else check(root.flags==(expected?39:32));
  }
  void run(int sdk){
    Build.VERSION.SDK_INT=sdk;
    started=true; state(false);
    playerVisible=true; state(false); // Portrait.
    config.orientation=2; state(true);
    expectInsets(113,0,0,0,0,0); // Reported 2048x942 phone: entire 942px available.
    expectInsets(0,26,113,300,26,300); // Reverse rotation, caption and keyboard.
    int changes=root.changes;
    full=new View();state(true);
    full=null;state(true);
    check(changes==root.changes); // No system bar flash on manual fullscreen toggles.
    updateSystemBars(true);state(true); // Re-focus must not replace the baseline.
    started=false;state(false);
    started=true;state(true);
    multi=true;state(false);
    full=new View();state(true); // Manual fullscreen keeps precedence.
    multi=false;config.orientation=1;state(true);
    full=null;state(false);
    config.orientation=2;state(true);
    playerVisible=false;state(false);
    expectInsets(113,0,0,0,113,47);
    if(sdk>=30){
      WindowInsetsController old=root.controller;
      root.controller=null;playerVisible=true;updateSystemBars(false);check(!immersiveBars);
      root.controller=old;updateSystemBars(true);state(true);
    }
    playerVisible=true;state(true);
    closed=true;state(false);
  }
  public static void main(String[] args){
    for(int sdk:new int[]{26,29,30,35,36})new PlayerWindowTest().run(sdk);
    System.out.println("Window policy (host JVM): "+assertions+" checks passed");
  }
}
"""

with tempfile.TemporaryDirectory() as work:
    source = Path(work) / "PlayerWindowTest.java"
    source.write_text(program, encoding="utf-8")
    subprocess.run(["java", "-jar", os.environ["ECJ_JAR"], "-17", "-proc:none", "-encoding", "UTF-8",
                    "-d", work, str(source)], check=True)
    subprocess.run(["java", "-cp", work, "PlayerWindowTest"], check=True)
