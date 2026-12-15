package dev.fy1.port;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Intent;
import android.content.res.AssetManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.os.Bundle;
import android.os.Build;
import android.graphics.Insets;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.util.Base64;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.util.Enumeration;
import java.util.HashSet;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.window.OnBackInvokedDispatcher;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.*;

public final class PortActivity extends Activity {
  private volatile Process backend;
  private volatile boolean closed;
  private ExecutorService workers;
  private ScheduledExecutorService timer;
  private BackupDocuments documents;
  private FrameLayout root;
  private TextView bootStatus;
  private long createdAt;
  private boolean startupFailed;
  private boolean keepingScreenOn;
  private WebView client;
  private View full;
  private WebChromeClient.CustomViewCallback fullCb;
  private boolean started;
  private boolean videoActive;
  private boolean playerVisible;
  private boolean immersiveBars;
  private boolean backPending;
  private Dialog exitPrompt;
  private int windowedSystemUi;

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    createdAt=android.os.SystemClock.elapsedRealtime();
    root=new FrameLayout(this);
    root.setBackgroundColor(Color.rgb(13,13,15));
    if(Build.VERSION.SDK_INT>=30){
      getWindow().setDecorFitsSystemWindows(false);
      root.setOnApplyWindowInsetsListener((view,insets)->{
        int paddingTypes=WindowInsets.Type.displayCutout()
          |(immersiveBars?WindowInsets.Type.captionBar():WindowInsets.Type.systemBars());
        Insets safe=insets.getInsets(paddingTypes);
        Insets ime=insets.getInsets(WindowInsets.Type.ime());
        view.setPadding(safe.left,safe.top,safe.right,Math.max(safe.bottom,ime.bottom));
        // The WebView is already inside this padding. Send updates, but
        // zero the dimensions handled here to avoid adding them again in CSS.
        return new WindowInsets.Builder(insets).setDisplayCutout(null)
          .setInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime(),Insets.NONE).build();
      });
    }
    // Text only: the first frame never waits on disk, a decoder or WebView.
    bootStatus=new TextView(this);
    bootStatus.setText("正在准备播放服务…");bootStatus.setTextSize(15);
    bootStatus.setTextColor(0xffc8c8ca);bootStatus.setGravity(Gravity.CENTER);
    bootStatus.setBackgroundColor(0xff0d0d0f);
    bootStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    root.addView(bootStatus,new FrameLayout.LayoutParams(-1,-1));
    setContentView(root);
    root.requestApplyInsets();
    if(Build.VERSION.SDK_INT>=33)
      getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::handlePlayerBack);
    workers=Executors.newSingleThreadExecutor();
    timer=Executors.newSingleThreadScheduledExecutor();
    workers.submit(this::startPrivateService);
  }
  private void showBootStatus(String text){
    runOnUiThread(()->{if(!closed&&!startupFailed&&bootStatus!=null)bootStatus.setText(text);});
  }
  private void revealPage(WebView view){
    if(view!=client||closed||bootStatus==null)return;
    root.removeView(bootStatus);bootStatus=null;
    logStartup("web-commit");
  }
  private void logStartup(String stage){
    android.util.Log.i("Fy1Native","Startup "+stage+" +"+(android.os.SystemClock.elapsedRealtime()-createdAt)+"ms");
  }
  private void startPrivateService() {
    String stage="paths";
    try {
      File libs=new File(getApplicationInfo().nativeLibraryDir);
      File node=tool(libs,"libfy1node.so");
      File ffmpeg=tool(libs,"libfy1ffmpeg.so");
      File python=tool(libs,"libfy1python.so");
      File ffprobe=tool(libs,"libfy1ffprobe.so");
      // Code and immutable asset names come only from the signed APK.
      File runtime=new File(getCodeCacheDir(),"renderer-"+BuildTag.VALUE);
      stage="assets";
      if(!runtime.isDirectory()&&!runtime.mkdirs()&&!runtime.isDirectory())throw new IOException();
      if(java.nio.file.Files.isSymbolicLink(runtime.toPath()))throw new IOException();
      // The watchdog executor is idle until launch. Refresh system trust on
      // every start while the worker stages assets and checks video support.
      Future<File> trust=timer.submit(()->systemTrustBundle(runtime));
      File host=new File(runtime,"host/host.js");
      File web=new File(runtime,"web");
      File pythonRoot=new File(runtime,"python");
      File profile=new File(getFilesDir(),"profile");
      boolean installed=RuntimeInstall.ensure(runtime,()->{
        if(closed)throw new InterruptedIOException();
        showBootStatus("正在解压播放组件…");
        AssetManager assets=getAssets();
        installTree(assets,"runtime",runtime,new byte[65536]);
        try(InputStream archive=assets.open("runtime/python-runtime.zip",AssetManager.ACCESS_STREAMING)){
          PythonRuntime.unpack(archive,pythonRoot);
        }
      });
      logStartup(installed?"assets-installed":"assets-cached");
      if(installed)showBootStatus("正在准备播放服务…");
      if(closed)return;
      if(!profile.isDirectory()&&!profile.mkdirs()&&!profile.isDirectory())throw new IOException();
      String tiers=hardwareVideoTiers();
      stage="android-system-ca";
      File ca=trust.get();
      if(closed)return;
      logStartup("runtime-ready");
      ProcessBuilder pb=new ProcessBuilder(node.getAbsolutePath(),"--use-openssl-ca",host.getAbsolutePath());
      pb.directory(runtime);
      Map<String,String> env=pb.environment();
      env.remove("HTTP_PROXY");env.remove("HTTPS_PROXY");env.remove("ALL_PROXY");env.remove("NODE_OPTIONS");env.remove("NODE_PATH");
      env.remove("http_proxy");env.remove("https_proxy");env.remove("all_proxy");
      if(BuildTag.SMOKE && getIntent().getBooleanExtra("fy1_fixture_debug",false))
        env.put("FY1_FIXTURE_TLS_DIAG","1");
      // Display the installed APK version, not the upstream desktop core version.
      try {
        String version=getPackageManager().getPackageInfo(getPackageName(),0).versionName;
        if(version!=null)env.put("FY1_ANDROID_VERSION",version);
      }catch(android.content.pm.PackageManager.NameNotFoundException ignored){}
      env.put("FY1_LOCAL_DATA",profile.getAbsolutePath());
      env.put("FY1_LOCAL_WEB",web.getAbsolutePath());
      env.put("FY1_LOCAL_FFMPEG",ffmpeg.getAbsolutePath());
      env.put("FY1_ANDROID_HW_VIDEO",tiers);
      env.put("FY1_LOCAL_FFPROBE",ffprobe.getAbsolutePath());
      env.put("SSL_CERT_FILE",ca.getAbsolutePath());
      env.put("NODE_EXTRA_CA_CERTS",ca.getAbsolutePath());
      env.put("FY1_LOCAL_CA_BUNDLE",ca.getAbsolutePath());
      env.put("FY1_LOCAL_YTDLP",new File(runtime,"yt-dlp.pyz").getAbsolutePath());
      env.put("FY1_LOCAL_PYTHON",python.getAbsolutePath());
      env.put("FY1_LOCAL_PYHOME",new File(runtime,"python/usr").getAbsolutePath());
      env.put("TMPDIR",getCacheDir().getAbsolutePath());
      env.put("HOME",profile.getAbsolutePath());
      env.put("LD_LIBRARY_PATH",libs.getAbsolutePath());
      pb.redirectErrorStream(true);
      stage="native-start";
      Process proc=pb.start();
      backend=proc;
      if(closed){proc.destroy();return;}
      ScheduledFuture<?> kill=timer.schedule(()->{if(!closed)proc.destroy();},25,TimeUnit.SECONDS);
      boolean ready=false;
      try(BufferedInputStream in=new BufferedInputStream(proc.getInputStream())) {
        String line;
        while((line=readLine(in))!=null) {
          if(line.equals("FY1_RUNTIME_OK node=24 ffmpeg=9.1 ffprobe=9.1 yt-dlp=2026.12.06"))
            android.util.Log.i("Fy1Native","Native toolchain ABI checks passed");
          if(line.equals("FY1_PY_NODE_OK") || line.equals("FY1_PY_NODE_FAILED"))
            android.util.Log.i("Fy1Native",line);
          if(line.equals("FY1_HLS_REMUX_OK"))
            android.util.Log.i("Fy1Native","On-device FFmpeg HLS remux and probe passed");
          if(!ready && line.matches("http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}/#fy1-cap=[0-9a-f]{64}")){
            ready=true;kill.cancel(false);timer.shutdownNow();
            logStartup("service-ready");
            String entry=line;
            runOnUiThread(()->{if(!closed&&!isFinishing())open(entry);});
          }
          if(!ready&&line.startsWith("CANNOT LINK EXECUTABLE"))
            android.util.Log.w("Fy1Native","Android linker rejected a bundled executable");
          if(!ready&&line.contains("Cannot find package"))
            android.util.Log.w("Fy1Native","Bundled Node modules could not be loaded");
          // Never record child output: URLs and provider diagnostics may contain credentials.
        }
      } finally {kill.cancel(false);}
      if(!closed){android.util.Log.w("Fy1Native","Native service exited before close");reportStartupFailure();}
    } catch(Exception e){
      if(!closed){android.util.Log.w("Fy1Native","Native startup failed at "+stage+" ("+e.getClass().getSimpleName()+")");reportStartupFailure();}
    }finally{timer.shutdownNow();}
  }
  // Called once from the private service's worker, not from the rendering thread.
  // Report only broad clear-video size/rate tiers. MediaCodec never starts here.
  private static String hardwareVideoTiers(){
    if(Build.VERSION.SDK_INT<29)return "";
    final String[] types={"video/avc","video/hevc","video/x-vnd.on2.vp9","video/av01"};
    final String[] labels={"avc","hevc","vp9","av1"};
    final int[][] sizes={{1280,720},{1920,1080},{2560,1440},{3840,2160}};
    HashSet<String> tiers=new HashSet<>();
    try {
      for(MediaCodecInfo codec:new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()){
        try {
          if(codec.isEncoder()||codec.isAlias()||!codec.isHardwareAccelerated()||codec.isSoftwareOnly())continue;
          for(String type:codec.getSupportedTypes())for(int i=0;i<types.length;i++){
            if(!types[i].equalsIgnoreCase(type))continue;
            try {
              MediaCodecInfo.VideoCapabilities caps=codec.getCapabilitiesForType(type).getVideoCapabilities();
              if(caps==null)continue;
              for(int[] size:sizes){
                int rate=caps.areSizeAndRateSupported(size[0],size[1],60)?60:
                  caps.areSizeAndRateSupported(size[0],size[1],30)?30:0;
                if(rate!=0)tiers.add(labels[i]+":"+size[1]+":"+rate);
              }
            }catch(RuntimeException ignored){} // Vendor capabilities can be incomplete.
          }
        }catch(RuntimeException ignored){}
      }
    }catch(RuntimeException|LinkageError ignored){} // A failed probe must not prevent playback.
    return android.text.TextUtils.join(",",tiers);
  }
  private void reportStartupFailure() {
    runOnUiThread(()->{
      if(closed||isFinishing()||startupFailed)return;
      startupFailed=true;
      if(bootStatus!=null)bootStatus.setText("播放服务未就绪");
      new AlertDialog.Builder(this)
      .setTitle(getApplicationInfo().loadLabel(getPackageManager())+" 无法启动").setMessage("安卓本地播放服务未就绪。退出后可重新打开应用。")
      .setPositiveButton("关闭",(d,w)->finish()).setCancelable(false).show();});
  }
  /** Use Android system roots for the packaged OpenSSL/Node runtime. No user CA or TLS bypass. */
  private static File systemTrustBundle(File runtime)throws Exception {
    KeyStore store=KeyStore.getInstance("AndroidCAStore");
    store.load(null,null);
    File target=new File(runtime,"android-system-ca.pem");
    File tmp=File.createTempFile("system-ca-",".tmp",runtime);
    HashSet<String> unique=new HashSet<>();
    try(Writer out=new BufferedWriter(new OutputStreamWriter(new FileOutputStream(tmp),StandardCharsets.US_ASCII))){
      Enumeration<String> aliases=store.aliases();
      while(aliases.hasMoreElements()){
        String alias=aliases.nextElement();
        if(!alias.startsWith("system:"))continue;
        Certificate cert=store.getCertificate(alias);
        if(cert==null||!"X.509".equals(cert.getType()))continue;
        String body=Base64.encodeToString(cert.getEncoded(),Base64.NO_WRAP);
        if(!unique.add(body))continue;
        if(unique.size()>1000)throw new IOException();
        out.write("-----BEGIN CERTIFICATE-----\n");
        for(int i=0;i<body.length();i+=64){
          out.write(body,i,Math.min(64,body.length()-i));
          out.write(10);
        }
        out.write("-----END CERTIFICATE-----\n");
      }
    }catch(Exception failure){tmp.delete();throw failure;}
    if(unique.size()<10||!tmp.renameTo(target)){tmp.delete();throw new IOException();}
    android.util.Log.i("Fy1Native","Android system roots loaded (TLS verification on)");
    return target;
  }
  private static File tool(File dir,String name)throws IOException{
    File p=new File(dir,name);
    if(!p.isFile()||!p.canExecute())throw new IOException();
    return p;
  }
  private static String readLine(BufferedInputStream in)throws IOException{
    ByteArrayOutputStream out=new ByteArrayOutputStream();
    int b;while((b=in.read())!=-1&&b!='\n'){if(out.size()<4096)out.write(b);}
    if(b==-1&&out.size()==0)return null;
    return out.toString("UTF-8").trim();
  }
  private static void installTree(AssetManager manager,String name,File out,byte[] bytes)throws IOException {
    if(Thread.currentThread().isInterrupted())throw new InterruptedIOException();
    if(name.equals("runtime/python-runtime.zip"))return; // Stream it once directly from the APK.
    String[] list=manager.list(name);
    if(list!=null&&list.length>0) {
      if((!out.isDirectory()&&!out.mkdirs())||!out.isDirectory())throw new IOException();
      for(String child:list){
        if(!child.matches("[a-zA-Z0-9_.@-]+")||child.equals(".")||child.equals(".."))throw new IOException();
        installTree(manager,name+"/"+child,new File(out,child),bytes);
      }
    } else {
      File temp=new File(out.getParentFile(),out.getName()+".tmp");
      try(InputStream from=manager.open(name);OutputStream to=new FileOutputStream(temp)){
        int len;while((len=from.read(bytes))!=-1)to.write(bytes,0,len);
      }
      if(!temp.renameTo(out))throw new IOException();
    }
  }
  /** Only explicit clicks in the bundled UI may launch public HTTPS room links.
   * The Android intent never carries cookies, credentials, or a local media URL. */
  private static boolean isOfficialViewer(Uri u) {
    if(!"https".equals(u.getScheme()) || u.getUserInfo()!=null || u.getPort()!=-1
        || u.getEncodedFragment()!=null || u.getEncodedPath()==null)return false;
    String host=u.getHost(), route=u.getEncodedPath(), query=u.getEncodedQuery();
    if(host==null || !host.equals(u.getEncodedAuthority()))return false;
    if("www.youtube.com".equals(host)) {
      return ("/watch".equals(route) && query!=null && query.matches("v=[A-Za-z0-9_-]{11}"))
        || (query==null && route.matches("/channel/UC[A-Za-z0-9_-]{22}/live"));
    }
    if(query!=null)return false;
    if("www.douyu.com".equals(host) || "live.bilibili.com".equals(host) || "live.douyin.com".equals(host))
      return route.matches("/[1-9][0-9]{0,19}");
    if("www.huya.com".equals(host))return route.matches("/[A-Za-z0-9_][A-Za-z0-9_-]{0,47}");
    return "www.twitch.tv".equals(host) && route.matches("/[A-Za-z0-9_]{1,25}");
  }
  private static final int OPEN_BACKUP=3101, SAVE_BACKUP=3102;
  private static final int BACKUP_MAX_BYTES=512*1024;

  /** One document request for this particular renderer. No file paths, permanent
   * grants or backup bytes in Intents, logs, saved state or the app's cache. */
  private final class BackupDocuments {
    private final WebView display;
    private final String privateRoot;
    // The startup executor stays occupied reading the local service's stdout.
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> openCallback;
    private String saveId;
    private byte[] saveBytes;
    BackupDocuments(WebView view,int port){
      display=view;privateRoot="http://127.0.0.1:"+port+"/";
    }
    // Called only on the UI thread. The bundled host also blocks subframes
    // via its default-src 'none' CSP. Never accept another loopback port.
    private boolean current(){
      if(closed||isFinishing()||documents!=this||client!=display||backend==null||!backend.isAlive())return false;
      String url=display.getUrl();
      return privateRoot.equals(url)||(url!=null&&url.startsWith(privateRoot+"#"));
    }
    private boolean busy(){return openCallback!=null||saveId!=null;}
    private void notifySave(String id,String status){
      if(!current())return;
      display.evaluateJavascript("window.dispatchEvent(new CustomEvent('fy1-backup-save-result',{detail:{id:"
        +org.json.JSONObject.quote(id)+",status:"+org.json.JSONObject.quote(status)+"}}))",null);
    }
    private void finishSave(String status){
      String id=saveId;saveId=null;saveBytes=null;
      if(id!=null)notifySave(id,status);
    }
    @JavascriptInterface public void saveJson(String id,String json){
      // WebView runs this method on its JS bridge thread. Bound the string
      // before encoding, then enforce the actual UTF-8 cap (including CJK).
      if(closed||id==null||!id.matches("[A-Za-z0-9_-]{1,64}"))return;
      String body=json!=null&&json.length()<=BACKUP_MAX_BYTES?json.trim():"";
      byte[] bytes=body.startsWith("{")&&body.endsWith("}")?json.getBytes(StandardCharsets.UTF_8):null;
      runOnUiThread(()->{
        if(!current()||id.equals(saveId))return;
        if(!started||busy()||bytes==null||bytes.length>BACKUP_MAX_BYTES){
          notifySave(id,"error");return;
        }
        saveId=id;saveBytes=bytes;
        Intent create=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
          .setType("application/json").putExtra(Intent.EXTRA_TITLE,"Fy1Sync-backup-"+java.time.LocalDate.now()+".json");
        try{startActivityForResult(create,SAVE_BACKUP);}
        catch(RuntimeException unavailable){finishSave("error");}
      });
    }
    boolean choose(WebView view,ValueCallback<Uri[]> callback,WebChromeClient.FileChooserParams params){
      boolean json=false;
      for(String types:params.getAcceptTypes())for(String type:types.split(","))
        if(".json".equalsIgnoreCase(type.trim())||"application/json".equalsIgnoreCase(type.trim()))json=true;
      if(view!=display||!current()||!started||busy()||!json||params.isCaptureEnabled()
          ||params.getMode()!=WebChromeClient.FileChooserParams.MODE_OPEN){
        callback.onReceiveValue(null);return true;
      }
      openCallback=callback;
      // Some document providers label .json as plain text or binary. The
      // renderer checks the selected file's byte size and backup schema.
      Intent open=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE,false)
        .putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"application/json","text/plain","application/octet-stream"});
      try{startActivityForResult(open,OPEN_BACKUP);}
      catch(RuntimeException unavailable){
        openCallback=null;callback.onReceiveValue(null);
        android.widget.Toast.makeText(PortActivity.this,"无法打开系统文件选择器",android.widget.Toast.LENGTH_SHORT).show();
      }
      return true;
    }
    private Uri selected(Intent result,int access){
      if(result==null)return null;
      Uri uri=result.getData();
      android.content.ClipData clip=result.getClipData();
      if(clip!=null){
        if(clip.getItemCount()!=1)return null;
        Uri only=clip.getItemAt(0).getUri();
        if(uri!=null&&!uri.equals(only))return null;
        uri=only;
      }
      if(uri==null||!"content".equals(uri.getScheme())||uri.getAuthority()==null
          ||uri.getAuthority().isEmpty()||uri.getUserInfo()!=null)return null;
      // Never pass a URI to WebView merely because the app could access it.
      // Require the explicit document grant awarded by the Android picker.
      return checkUriPermission(uri,android.os.Process.myPid(),android.os.Process.myUid(),access)
          ==android.content.pm.PackageManager.PERMISSION_GRANTED?uri:null;
    }
    void result(int request,int code,Intent data){
      int grant=request==OPEN_BACKUP?Intent.FLAG_GRANT_READ_URI_PERMISSION:Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
      Uri uri;
      try{uri=code==RESULT_OK&&current()?selected(data,grant):null;}
      catch(RuntimeException malformed){uri=null;}
      if(request==OPEN_BACKUP&&openCallback!=null){
        ValueCallback<Uri[]> callback=openCallback;openCallback=null;
        callback.onReceiveValue(uri==null?null:new Uri[]{uri});
        if(code==RESULT_OK&&uri==null&&current())
          android.widget.Toast.makeText(PortActivity.this,"无法读取所选文件，请重新选择",android.widget.Toast.LENGTH_SHORT).show();
      }else if(request==SAVE_BACKUP&&saveBytes!=null){
        if(uri==null){finishSave(code==RESULT_CANCELED?"cancelled":"error");return;}
        Uri target=uri;byte[] bytes=saveBytes;saveBytes=null;
        io.execute(()->{
          if(closed||Thread.currentThread().isInterrupted())return;
          boolean written=false;
          try(OutputStream output=getContentResolver().openOutputStream(target,"wt")){
            if(output==null)throw new IOException();
            output.write(bytes);output.flush();
            written=true;
          }catch(IOException|RuntimeException failed){written=false;}
          String status=written?"saved":"error";
          runOnUiThread(()->finishSave(status));
        });
      }
    }
    void release(){
      documents=null;saveId=null;saveBytes=null;io.shutdownNow();
      ValueCallback<Uri[]> callback=openCallback;openCallback=null;
      if(callback!=null)callback.onReceiveValue(null);
    }
  }
  @Override protected void onActivityResult(int request,int code,Intent data){
    super.onActivityResult(request,code,data);
    if(documents!=null&&(request==OPEN_BACKUP||request==SAVE_BACKUP))documents.result(request,code,data);
  }
  private void open(String entry){
    final int port=Uri.parse(entry).getPort();
    if(port<=0||port>65535){reportStartupFailure();return;}
    showBootStatus("正在打开直播工作台…");
    if(BuildTag.SMOKE && getIntent().getBooleanExtra("fy1_fixture_debug",false))
      WebView.setWebContentsDebuggingEnabled(true);
    try{client=new WebView(this);}
    catch(RuntimeException unavailable){reportStartupFailure();return;}
    client.setBackgroundColor(0xff0d0d0f);
    WebSettings options=client.getSettings();
    options.setJavaScriptEnabled(true);options.setDomStorageEnabled(true);
    // Keep the app viewport fixed; this does not change system magnification.
    options.setSupportZoom(false);
    options.setBuiltInZoomControls(false);
    options.setDisplayZoomControls(false);
    options.setAllowFileAccess(false);options.setAllowContentAccess(false);
    options.setMediaPlaybackRequiresUserGesture(false);
    options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    options.setSupportMultipleWindows(false);
    final WebView display=client;
    final BackupDocuments picker=new BackupDocuments(display,port);
    documents=picker;
    client.addJavascriptInterface(picker,"Fy1AndroidBackup");
    // Local renderer screen state only; no file, network or privilege methods.
    client.addJavascriptInterface(new Object(){
      @JavascriptInterface public void setVideoActive(boolean active){
        runOnUiThread(()->{
          if(closed||client!=display||videoActive==active)return;
          videoActive=active;updateScreenFlag();
        });
      }
      // A paused player is still on screen; a playing preview under the
      // workbench is not. Never infer this from a wake lock or control taps.
      @JavascriptInterface public void setPlayerVisible(boolean visible){
        runOnUiThread(()->{
          if(closed||client!=display||playerVisible==visible)return;
          playerVisible=visible;updateSystemBars(false);
        });
      }
    },"Fy1AndroidScreen");
    client.setWebViewClient(new WebViewClient(){
      @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){
        if(v==client&&playerVisible){playerVisible=false;updateSystemBars(false);}
      }
      @Override public void onPageCommitVisible(WebView v,String url){revealPage(v);}
      @Override public void onPageFinished(WebView v,String url){revealPage(v);}
      @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest req){
        Uri u=req.getUrl();
        if("http".equals(u.getScheme())&&"127.0.0.1".equals(u.getHost())&&u.getPort()==port&&u.getUserInfo()==null)return false;
        if(req.isForMainFrame() && req.hasGesture() && !req.isRedirect() && isOfficialViewer(u)) {
          try {
            startActivity(new Intent(Intent.ACTION_VIEW,u).addCategory(Intent.CATEGORY_BROWSABLE));
          } catch(android.content.ActivityNotFoundException ignored) {
            new AlertDialog.Builder(PortActivity.this).setMessage("未找到可打开该直播间的应用。")
              .setPositiveButton("关闭",null).show();
          }
        }
        return true;
      }
      @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){
        picker.release();
        playerVisible=false;
        // A dead renderer can no longer receive its custom-view callback.
        fullCb=null;if(full!=null){root.removeView(full);full=null;}
        root.removeView(v);v.destroy();client=null;videoActive=false;
        updateScreenFlag();updateSystemBars(false);reportStartupFailure();return true;
      }
    });
    client.setWebChromeClient(new WebChromeClient(){
      @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
        return picker.choose(view,callback,params);
      }
      @Override public void onShowCustomView(View v,CustomViewCallback cb){
        if(full!=null){cb.onCustomViewHidden();return;}full=v;fullCb=cb;
        client.setVisibility(View.GONE);root.addView(v,new FrameLayout.LayoutParams(-1,-1));
        updateSystemBars(false);
      }
      @Override public void onHideCustomView(){leaveFull();}
    });
    root.addView(client,0,new FrameLayout.LayoutParams(-1,-1));client.loadUrl(entry);
    if(!started)client.onPause();
  }
  @Override protected void onStart(){
    super.onStart();started=true;if(client!=null)client.onResume();updateScreenFlag();updateSystemBars(false);
  }
  @Override protected void onStop(){
    started=false;updateScreenFlag();updateSystemBars(false);if(client!=null)client.onPause();super.onStop();
  }
  @Override public void onConfigurationChanged(Configuration config){
    super.onConfigurationChanged(config);updateSystemBars(false);
  }
  @Override public void onMultiWindowModeChanged(boolean multi,Configuration config){
    super.onMultiWindowModeChanged(multi,config);updateSystemBars(false);
  }
  @Override public void onWindowFocusChanged(boolean focused){
    super.onWindowFocusChanged(focused);
    if(focused)updateSystemBars(true);
  }
  private void updateScreenFlag(){
    boolean needed=started&&videoActive&&!closed;
    if(keepingScreenOn==needed)return;
    keepingScreenOn=needed;
    if(needed)getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }
  // Landscape borrows only the native fullscreen geometry. Do not request
  // a WebView custom view, lock rotation, or change the Android back stack.
  private void updateSystemBars(boolean refocused){
    boolean immersive=started&&!closed&&(full!=null||(playerVisible&&!isInMultiWindowMode()
      &&getResources().getConfiguration().orientation==Configuration.ORIENTATION_LANDSCAPE));
    if(immersive==immersiveBars&&!(refocused&&immersive))return;
    View decor=getWindow().getDecorView();
    if(Build.VERSION.SDK_INT>=30){
      WindowInsetsController controller=decor.getWindowInsetsController();
      if(controller==null)return; // Retry when this window receives focus.
      int bars=WindowInsets.Type.statusBars()|WindowInsets.Type.navigationBars();
      // Do not overwrite the baseline when inline and manual modes overlap.
      if(immersive&&!immersiveBars)windowedSystemUi=controller.getSystemBarsBehavior();
      immersiveBars=immersive;
      if(immersive){
        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(bars);
      }else{
        controller.setSystemBarsBehavior(windowedSystemUi);
        controller.show(bars);
      }
    }else{
      if(immersive&&!immersiveBars)windowedSystemUi=decor.getSystemUiVisibility();
      immersiveBars=immersive;
      decor.setSystemUiVisibility(immersive?windowedSystemUi|View.SYSTEM_UI_FLAG_FULLSCREEN
        |View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY:windowedSystemUi);
    }
    root.requestApplyInsets();
  }
  private void leaveFull(){
    if(full==null)return;
    root.removeView(full);full=null;if(client!=null)client.setVisibility(View.VISIBLE);
    updateSystemBars(false);
    if(fullCb!=null){fullCb.onCustomViewHidden();fullCb=null;}
  }
  @Override public void onBackPressed(){
    handlePlayerBack();
  }
  private void handlePlayerBack(){
    if(closed||isFinishing())return;
    if(exitPrompt!=null&&exitPrompt.isShowing()){exitPrompt.dismiss();return;}
    // Android normally dismisses the IME before delivering Back. Some
    // WebViews/OEMs deliver it here with the keyboard still visible.
    if(Build.VERSION.SDK_INT>=30){
      View decor=getWindow().getDecorView();
      WindowInsets insets=decor.getRootWindowInsets();
      WindowInsetsController controller=decor.getWindowInsetsController();
      if(insets!=null&&controller!=null&&insets.isVisible(WindowInsets.Type.ime())){
        controller.hide(WindowInsets.Type.ime());
        return;
      }
    }
    final WebView current=client;
    if(current==null){continuePlayerBack(null);return;}
    if(backPending)return;
    // A player menu may sit above the fullscreen WebView. Give it first
    // refusal, but let Android dismiss its own custom view if unhandled.
    final View previousFull=full;
    backPending=true;
    // If the player didn't consume Back, reuse its display accent. No extra
    // script interface, disk read or second asynchronous round trip.
    current.evaluateJavascript("(typeof window.fy1ClosePlayerLayer==='function'&&window.fy1ClosePlayerLayer("+(previousFull!=null)+"))"
        +"||(document.querySelector('.studio')||document.documentElement).style.getPropertyValue('--android-accent').trim()",handled->{
      backPending=false;
      if(!closed&&client==current&&full==previousFull&&!"true".equals(handled))continuePlayerBack(handled);
    });
  }
  private int dp(int value){
    return Math.round(value*getResources().getDisplayMetrics().density);
  }
  private GradientDrawable rounded(int fill,int radius){
    GradientDrawable shape=new GradientDrawable();
    shape.setColor(fill);shape.setCornerRadius(dp(radius));
    return shape;
  }
  private Button exitAction(String label,int ink,int fill,int ripple){
    Button button=new Button(this);
    button.setAllCaps(false);button.setText(label);button.setTextColor(ink);
    button.setSingleLine(false);button.setGravity(Gravity.CENTER);
    button.setTextSize(16);button.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
    button.setStateListAnimator(null);button.setBackgroundTintList(null);
    button.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple),rounded(fill,26),null));
    button.setMinWidth(0);button.setMinHeight(dp(52));
    button.setPadding(dp(8),dp(10),dp(8),dp(10));
    return button;
  }
  private void sizeExitDialog(Window window){
    // Use the current safe window, including when a tablet enters split
    // screen. The system already insets a floating dialog from its bars.
    int available=root.getWidth()-root.getPaddingLeft()-root.getPaddingRight();
    int height=root.getHeight()-root.getPaddingTop()-root.getPaddingBottom();
    if(available<=0)available=dp(getResources().getConfiguration().screenWidthDp);
    if(height<=0)height=dp(getResources().getConfiguration().screenHeightDp);
    boolean bottom=available<dp(600)&&height>available&&height>=dp(320);
    WindowManager.LayoutParams bounds=window.getAttributes();
    bounds.width=Math.max(1,Math.min(dp(380),available-dp(32)));
    bounds.height=WindowManager.LayoutParams.WRAP_CONTENT;
    bounds.gravity=bottom?Gravity.BOTTOM|Gravity.CENTER_HORIZONTAL:Gravity.CENTER;
    bounds.y=bottom?dp(16):0;
    window.setAttributes(bounds);
  }
  private void continuePlayerBack(String result){
    if(full!=null){leaveFull();return;}
    // The loopback WebView hosts a single-page player. Its browser history
    // is not the app's page stack. At the root, don't stop a live stream
    // from one unintended system swipe, regardless of the renderer state.
    if(closed||isFinishing()||exitPrompt!=null)return;
    int accent=0xffffaec8;
    if(result!=null&&result.matches("\"#[0-9a-fA-F]{6}\"")){
      int color=Color.parseColor(result.substring(1,8));
      if(Color.luminance(color)>=0.28f)accent=color;
    }
    Dialog prompt=new Dialog(this,android.R.style.Theme_Material_Dialog_NoActionBar);
    prompt.setCancelable(true);prompt.setCanceledOnTouchOutside(true);
    Window window=prompt.getWindow();
    window.setBackgroundDrawable(rounded(0xff1d1e22,28));
    window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
    window.setDimAmount(.60f);
    // Floating windows fit system bars and cutouts. Allow scrolling if
    // landscape, split-screen or a large system font leaves too little room.
    ScrollView scroll=new ScrollView(this);
    scroll.setBackground(rounded(0xff1d1e22,28));scroll.setClipToOutline(true);
    LinearLayout card=new LinearLayout(this);
    card.setOrientation(LinearLayout.VERTICAL);card.setGravity(Gravity.CENTER_HORIZONTAL);
    card.setPadding(dp(20),dp(24),dp(20),dp(20));
    ImageView logo=new ImageView(this);
    logo.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));
    logo.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    card.addView(logo,dp(44),dp(44));
    TextView title=new TextView(this);
    title.setText("退出 "+getApplicationInfo().loadLabel(getPackageManager())+"？");
    title.setTextSize(20);title.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
    title.setTextColor(0xfff5f5f5);title.setGravity(Gravity.CENTER);
    title.setPadding(0,dp(12),0,0);
    if(Build.VERSION.SDK_INT>=28)title.setAccessibilityHeading(true);
    prompt.setTitle(title.getText());
    card.addView(title,-1,-2);
    TextView hint=new TextView(this);
    hint.setText("退出会停止当前播放。");hint.setTextSize(14);
    hint.setTextColor(0xffc8c8ca);hint.setGravity(Gravity.CENTER);
    hint.setPadding(0,dp(6),0,dp(22));
    card.addView(hint,-1,-2);
    LinearLayout actions=new LinearLayout(this);
    actions.setOrientation(LinearLayout.HORIZONTAL);actions.setBaselineAligned(false);
    Button stay=exitAction("留在应用",0xff11171c,accent,0x24000000);
    Button exit=exitAction("退出",0xffffb8b3,0xff343439,0x24ffffff);
    stay.setOnClickListener(v->prompt.cancel());
    exit.setOnClickListener(v->{prompt.dismiss();finish();});
    actions.addView(stay,new LinearLayout.LayoutParams(0,-1,1));
    LinearLayout.LayoutParams exitParams=new LinearLayout.LayoutParams(0,-1,1);
    exitParams.setMarginStart(dp(12));
    actions.addView(exit,exitParams);
    card.addView(actions,-1,-2);
    scroll.addView(card,-1,-2);
    prompt.setContentView(scroll);
    sizeExitDialog(window);
    exitPrompt=prompt;
    View.OnLayoutChangeListener resize=(v,l,t,r,b,oldL,oldT,oldR,oldB)->{
      if(exitPrompt==prompt&&prompt.isShowing())sizeExitDialog(window);
    };
    root.addOnLayoutChangeListener(resize);
    prompt.setOnDismissListener(dialog->{
      root.removeOnLayoutChangeListener(resize);
      if(exitPrompt==prompt)exitPrompt=null;
    });
    prompt.show();
  }
  @Override protected void onDestroy(){
    closed=true;videoActive=false;playerVisible=false;updateScreenFlag();leaveFull();updateSystemBars(false);
    if(documents!=null)documents.release();
    if(exitPrompt!=null){exitPrompt.dismiss();exitPrompt=null;}
    if(client!=null){root.removeView(client);client.destroy();client=null;}
    Process p=backend;if(p!=null)p.destroy();
    if(workers!=null)workers.shutdownNow();if(timer!=null)timer.shutdownNow();
    super.onDestroy();
  }
}
