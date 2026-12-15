package dev.fy1.port;

import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;

/** The manifest has a single app process. Concurrent Activities share this lock. */
final class RuntimeInstall {
  interface Installer { void install()throws IOException; }
  // Match the privately packaged CPython 3.14 and Android OpenSSL build.
  // A .ready file from the older, versioned Termux payload is not sufficient.
  private static final String PY="python/usr/lib/python3.14/";
  private static final String[] REQUIRED={
    "host/host.js","host/network-runtime.cjs","web/index.html","yt-dlp.pyz",
    "python/usr/lib/libpython3.14.so","python/usr/lib/libssl.so","python/usr/lib/libcrypto.so",
    PY+"_android_support.py",PY+"encodings/__init__.py",PY+"ssl.py"
  };

  private static boolean present(File root,String path){
    File file=new File(root,path);
    return Files.isRegularFile(file.toPath(),LinkOption.NOFOLLOW_LINKS)&&file.length()>0;
  }

  private static boolean extensions(File root,String arch){
    String suffix=".cpython-314-"+arch+"-linux-android.so";
    String dir=PY+"lib-dynload/";
    return present(root,dir+"_ssl"+suffix)&&present(root,dir+"_hashlib"+suffix)
        &&present(root,dir+"_posixsubprocess"+suffix);
  }

  private static boolean complete(File root){
    for(String path:REQUIRED)if(!present(root,path))return false;
    // Production arm64 and the separate x86_64 development bundle must each
    // have a complete, matching set of TLS and subprocess extensions.
    return extensions(root,"aarch64")||extensions(root,"x86_64");
  }

  // Never publish a partial tree. If Android kills the process while staging,
  // the next worker repeats installation from the signed APK, not the cache.
  static synchronized boolean ensure(File root,Installer installer)throws IOException {
    if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
    if(Files.isSymbolicLink(root.toPath())||!root.isDirectory())throw new IOException();
    File marker=new File(root,".ready");
    if(Files.isRegularFile(marker.toPath(),LinkOption.NOFOLLOW_LINKS)&&complete(root))return false;
    Files.deleteIfExists(marker.toPath());
    installer.install();
    if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
    if(!complete(root)||!marker.createNewFile())throw new IOException();
    return true;
  }
}
