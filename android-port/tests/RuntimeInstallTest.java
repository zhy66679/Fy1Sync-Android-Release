package dev.fy1.port;

import java.io.*;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.Pattern;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.*;

/** Host JVM regression. Never reads an installed app or executes native code. */
public final class RuntimeInstallTest {
  static void check(boolean value)throws IOException{if(!value)throw new IOException("test failure");}
  static void expectFailure(RuntimeInstall.Installer test)throws IOException{
    try{test.install();}catch(IOException expected){return;}
    throw new AssertionError("invalid input accepted");
  }
  static void file(Path root,String relative)throws IOException{
    Path p=root.resolve(relative); Files.createDirectories(p.getParent()); Files.write(p,new byte[]{1});
  }
  static void unpack(Path zip,Path root,boolean copy)throws IOException{
    long start=System.nanoTime();
    try(InputStream in=Files.newInputStream(zip)){
      if(copy)PythonRuntime.unpack(in,root.toFile(),(link,source)->{throw new IOException("hard links unavailable");});
      else PythonRuntime.unpack(in,root.toFile());
    }
    System.out.printf("JVM %s %.2f ms%n",copy?"copy":"link",(System.nanoTime()-start)/1e6);
  }
  // Derive the expected links independently of the packed header: the old
  // 49-alias fixture is not representative of every ABI or OpenSSL build.
  private static final Pattern SHARED=Pattern.compile("usr/lib/lib[A-Za-z0-9_+.-]+\\.so(?:\\.[0-9]+)*");
  static void verify(Path baseline,Path root,boolean copy)throws Exception{
    Set<Object> unique=new HashSet<>();
    Map<String,Object> libraryInodes=new HashMap<>();
    MessageDigest digest=MessageDigest.getInstance("SHA-256");
    int count=0,aliases=0;long total=0,stored=0;
    try(ZipFile zip=new ZipFile(baseline.toFile())){
      Enumeration<? extends ZipEntry> entries=zip.entries();
      while(entries.hasMoreElements()){
        ZipEntry e=entries.nextElement();Path p=root.resolve(e.getName());
        check(Files.isRegularFile(p,LinkOption.NOFOLLOW_LINKS));
        check(Files.getPosixFilePermissions(p).equals(PosixFilePermissions.fromString("rw-------")));
        byte[] expected;
        try(InputStream input=zip.getInputStream(e)){expected=input.readAllBytes();}
        check(Arrays.equals(expected,Files.readAllBytes(p)));
        total+=e.getSize();count++;
        Object inode=Files.getAttribute(p,"unix:ino");
        Object original=null;
        if(SHARED.matcher(e.getName()).matches()){
          String key=Base64.getEncoder().encodeToString(digest.digest(expected));
          original=libraryInodes.putIfAbsent(key,inode);
          if(original!=null)aliases++;
        }
        if(!copy&&original!=null)check(original.equals(inode));
        else {check(unique.add(inode));stored+=e.getSize();}
      }
    }
    try(java.util.stream.Stream<Path> paths=Files.walk(root)){
      check(paths.filter(Files::isRegularFile).count()==count);
    }
    check(copy?unique.size()==count:unique.size()==count-aliases);
    System.out.printf("verified %d files, %d inodes, %d logical bytes, %d unique bytes%n",count,unique.size(),total,stored);
  }
  static void checkRuntimeRepair(Path root,Path test)throws IOException{
    Path marker=root.resolve(".ready"),saved=test.resolve("held-file");
    Path py=root.resolve("python/usr/lib/python3.14");
    String abi=Files.exists(py.resolve("lib-dynload/_ssl.cpython-314-aarch64-linux-android.so"))
        ?"aarch64":"x86_64";
    String suffix=".cpython-314-"+abi+"-linux-android.so";
    // Even with a ready marker, a missing dependency must force restaging.
    for(Path required:new Path[]{py.getParent().resolve("libpython3.14.so"),
        py.getParent().resolve("libssl.so"),py.getParent().resolve("libcrypto.so"),
        py.resolve("encodings/__init__.py"),py.resolve("_android_support.py"),py.resolve("ssl.py"),
        py.resolve("lib-dynload/_ssl"+suffix),py.resolve("lib-dynload/_hashlib"+suffix),
        py.resolve("lib-dynload/_posixsubprocess"+suffix)}){
      Files.move(required,saved);
      expectFailure(()->RuntimeInstall.ensure(root.toFile(),()->{}));
      check(!Files.exists(marker));
      check(RuntimeInstall.ensure(root.toFile(),()->Files.move(saved,required)));
    }
    check(!RuntimeInstall.ensure(root.toFile(),()->{throw new IOException();}));
  }
  static void badArchive(Path root,String path,String data)throws IOException{
    ByteArrayOutputStream bytes=new ByteArrayOutputStream();
    try(ZipOutputStream zip=new ZipOutputStream(bytes)){
      zip.putNextEntry(new ZipEntry("_fy1_v1/100/1/100"));zip.closeEntry();
      zip.putNextEntry(new ZipEntry("usr/lib/liba.so"));zip.write(1);zip.closeEntry();
      zip.putNextEntry(new ZipEntry(path));zip.write(data.getBytes("US-ASCII"));zip.closeEntry();
      for(int i=2;i<100;i++){
        zip.putNextEntry(new ZipEntry("usr/etc/"+i));zip.write(1);zip.closeEntry();
      }
    }
    expectFailure(()->PythonRuntime.unpack(new ByteArrayInputStream(bytes.toByteArray()),root.toFile()));
  }
  public static void main(String[] args)throws Exception{
    Path base=Paths.get(args[0]),packed=Paths.get(args[1]),test=Paths.get(args[2]);
    Path root=Files.createDirectory(test.resolve("cache")),marker=root.resolve(".ready"),python=root.resolve("python");
    expectFailure(()->RuntimeInstall.ensure(root.toFile(),()->{file(root,"host/host.js");throw new IOException();}));
    check(!Files.exists(marker));
    expectFailure(()->RuntimeInstall.ensure(root.toFile(),()->{}));
    check(!Files.exists(marker));
    AtomicInteger starts=new AtomicInteger();
    RuntimeInstall.Installer installer=()->{
      starts.incrementAndGet();
      file(root,"host/network-runtime.cjs");file(root,"yt-dlp.pyz");file(root,"web/index.html");
      unpack(packed,python,false);
      check(!Files.exists(marker));
    };
    ExecutorService pool=Executors.newFixedThreadPool(2);
    try{
      Callable<Boolean> startup=()->RuntimeInstall.ensure(root.toFile(),installer);
      Future<Boolean> a=pool.submit(startup),b=pool.submit(startup);
      check(a.get()!=b.get()&&starts.get()==1&&Files.isRegularFile(marker));
      check(!startup.call()&&starts.get()==1);
      verify(base,python,false);
      checkRuntimeRepair(root,test);
      Files.delete(root.resolve("web/index.html"));
      check(startup.call()&&starts.get()==2);
      verify(base,python,false);
    }finally{pool.shutdownNow();}
    Files.delete(marker);
    expectFailure(()->RuntimeInstall.ensure(root.toFile(),()->Thread.currentThread().interrupt()));
    check(Thread.interrupted()&&!Files.exists(marker));
    unpack(packed,python,true);verify(base,python,true);
    Path bad=test.resolve("bad");
    badArchive(bad,"_fy1_copy/liba.so/libb.so/1/00000000","");
    badArchive(bad,"_fy1_copy/liba.so/libb.so/2/a505df1b","");
    badArchive(bad,"_fy1_copy/liba.so/liba.so/1/a505df1b","");
    badArchive(bad,"_fy1_copy/libc.so/libb.so/1/a505df1b","");
    badArchive(bad,"_fy1_copy/liba.so/libb.so/1/a505df1b","x");
    badArchive(bad,"_fy1_copy/liba.so/../libb.so/1/a505df1b","");
    badArchive(bad,"usr/../../escaped","x");
    check(!Files.exists(test.resolve("escaped")));
    Path outside=Files.createDirectory(test.resolve("outside"));
    Files.createSymbolicLink(test.resolve("symlink"),outside);
    expectFailure(()->unpack(packed,test.resolve("symlink"),false));
    Files.createDirectories(test.resolve("sub/usr"));
    Files.createSymbolicLink(test.resolve("sub/usr/lib"),outside);
    expectFailure(()->unpack(packed,test.resolve("sub"),false));
    try(java.util.stream.Stream<Path> paths=Files.list(outside)){check(paths.count()==0);}
    System.out.println("PASS: CPython/SSL cache repair, concurrent, warm, interrupted, retry, corrupt aliases, traversal, symlinks");
  }
}
