package dev.fy1.port;

import java.io.*;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.HashMap;
import java.util.HashSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Streaming reader for pack-python.py. Only called on a worker with signed APK assets. */
final class PythonRuntime {
  private static final String LIB="lib[A-Za-z0-9_+.-]{1,96}\\.so(?:\\.[0-9]+)*";
  private static final Pattern FILE=Pattern.compile("usr/[a-zA-Z0-9_+./-]{1,240}");
  private static final Pattern LIBRARY=Pattern.compile("usr/lib/("+LIB+")");
  private static final Pattern HEADER=Pattern.compile("_fy1_v1/([0-9]{1,5})/([0-9]{1,3})/([0-9]{1,9})");
  private static final Pattern COPY=Pattern.compile("_fy1_copy/("+LIB+")/("+LIB+")/([0-9]{1,9})/([0-9a-f]{8})");
  private static final long MAX=130L*1024L*1024L;
  interface Linker { void create(Path link,Path existing)throws IOException; }

  static void unpack(InputStream archive,File parent)throws IOException {
    unpack(archive,parent,Files::createLink);
  }
  static void unpack(InputStream archive,File parent,Linker linker)throws IOException {
    if(Files.isSymbolicLink(parent.toPath()))throw new IOException();
    File root=parent.getCanonicalFile();
    HashSet<String> names=new HashSet<>();
    HashSet<File> dirs=new HashSet<>();
    HashMap<String,ZipEntry> originals=new HashMap<>();
    byte[] bytes=new byte[65536];
    try(ZipInputStream zip=new ZipInputStream(new BufferedInputStream(archive,65536))){
      ZipEntry e=zip.getNextEntry();
      if(e==null||zip.read()!=-1)throw new IOException();
      Matcher header=HEADER.matcher(e.getName());
      if(!header.matches())throw new IOException();
      int files=Integer.parseInt(header.group(1)),aliases=Integer.parseInt(header.group(2));
      long remaining=Long.parseLong(header.group(3));
      if(files<100||files>12000||aliases>256||remaining<=0||remaining>MAX)throw new IOException();
      while((e=zip.getNextEntry())!=null){
        if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
        if(names.size()>=files||e.isDirectory())throw new IOException();
        String name=e.getName();
        if(name.startsWith("_fy1_copy/")){
          Matcher row=COPY.matcher(name);
          if(!row.matches()||zip.read()!=-1||--aliases<0)throw new IOException();
          String origin=row.group(1),dest=row.group(2);
          ZipEntry original=originals.get(origin);
          if(original==null||original.getSize()!=Long.parseLong(row.group(3))
              ||original.getCrc()!=Long.parseLong(row.group(4),16)
              ||!names.add("usr/lib/"+dest)||(remaining-=original.getSize())<0)throw new IOException();
          // Only a previous, ordinary file from this extraction may be linked.
          // Never accept relative paths, symlinks or chains of aliases.
          File dir=new File(root,"usr/lib");
          Path source=new File(dir,origin).toPath(),target=new File(dir,dest).toPath();
          if(!Files.isRegularFile(source,LinkOption.NOFOLLOW_LINKS)||Files.isSymbolicLink(target))throw new IOException();
          Files.deleteIfExists(target); // Incomplete installs have no .ready marker.
          try{linker.create(target,source);}
          catch(IOException|UnsupportedOperationException|SecurityException unavailable){
            // Some devices forbid app hard links. A private regular copy works too.
            try(InputStream input=new FileInputStream(source.toFile())){
              writeFile(input,target.toFile(),original.getSize(),bytes);
            }
          }
          continue;
        }
        if(!FILE.matcher(name).matches()||name.contains("//")||name.contains("/./")||name.contains("/../")
            ||name.endsWith("/.")||name.endsWith("/..")||!names.add(name))throw new IOException();
        File target=new File(root,name);
        File dir=target.getParentFile();
        if(dirs.add(dir)){
          if(!dir.equals(dir.getCanonicalFile())||(!dir.isDirectory()&&!dir.mkdirs()))throw new IOException();
        }
        if(Files.isSymbolicLink(target.toPath()))throw new IOException();
        remaining-=writeFile(zip,target,remaining,bytes);
        Matcher library=LIBRARY.matcher(name);
        if(library.matches())originals.put(library.group(1),e);
      }
      if(remaining!=0||names.size()!=files||aliases!=0||originals.isEmpty())throw new IOException();
    }
  }
  private static long writeFile(InputStream input,File target,long limit,byte[] bytes)throws IOException{
    File temp=Files.createTempFile(target.getParentFile().toPath(),".part-",".tmp",
      PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).toFile();
    long size=0;
    try{
      try(OutputStream out=new FileOutputStream(temp)){
        int n;while((n=input.read(bytes))!=-1){
          size+=n;if(size>limit)throw new IOException();
          out.write(bytes,0,n);
        }
      }
      if(!temp.renameTo(target))throw new IOException();
      return size;
    }catch(IOException|RuntimeException failure){temp.delete();throw failure;}
  }
}
