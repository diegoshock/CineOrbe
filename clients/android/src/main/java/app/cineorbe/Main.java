package app.cineorbe;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.net.URI;

public final class Main extends Activity {
    private WebView web;
    private URI server;
    private View custom;
    private WebChromeClient.CustomViewCallback callback;

    public void onCreate(Bundle state) {
        super.onCreate(state);
        setup();
    }
    private Button action(String label) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextColor(Color.WHITE);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.rgb(193,17,54)));
        return button;
    }
    private void setup() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(48,64,48,64);
        box.setBackgroundColor(Color.rgb(12,9,16));
        TextView title = new TextView(this);
        title.setText("Cineorbe");
        title.setTextSize(32);
        EditText address = new EditText(this);
        address.setHint("https://cineorbe.ejemplo");
        address.setSingleLine();
        address.setText(getPreferences(0).getString("server",""));
        Button connect = action("Conectar");
        connect.setOnClickListener(v -> {
            try {
                URI url = URI.create(address.getText().toString().trim());
                if (!valid(url)) throw new IllegalArgumentException();
                server = url;
                getPreferences(0).edit().putString("server",url.toString()).apply();
                open();
            } catch (IllegalArgumentException ex) {
                address.setError("Usa HTTPS o la IP privada de tu NAS con el puerto, sin rutas");
            }
        });
        Button files = action("Vídeos del dispositivo");
        files.setOnClickListener(v -> {
            try {startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("video/*"),1);}
            catch(ActivityNotFoundException e){Toast.makeText(this,"Instala un explorador de archivos",Toast.LENGTH_LONG).show();}
        });
        box.addView(title);
        box.addView(address);
        box.addView(connect);
        box.addView(files);
        Button saved = action("Mis descargas");
        saved.setOnClickListener(v -> {
            java.io.File dir=getExternalFilesDir(android.os.Environment.DIRECTORY_MOVIES);
            java.io.File[] list=dir==null?null:dir.listFiles(f->f.isFile()&&!f.getName().endsWith(".part"));
            if(list==null||list.length==0){show("Sin descargas");return;}
            String[] names=new String[list.length];
            for(int i=0;i<list.length;i++)names[i]=list[i].getName();
            new AlertDialog.Builder(this).setTitle("Descargas").setItems(names,(dialog,index)->{
                java.io.File file=list[index];
                new AlertDialog.Builder(this).setTitle(file.getName())
                    .setPositiveButton("Reproducir",(d,n)->play(Uri.fromFile(file)))
                    .setNegativeButton("Borrar",(d,n)->show(file.delete()?"Eliminado":"No se pudo eliminar")).show();
            }).show();
        });
        box.addView(saved);
        setContentView(box);
        if(web!=null){web.destroy();web=null;}
    }
    private boolean valid(URI url) {
        String host = url.getHost();
        if(host==null || url.getUserInfo()!=null || url.getQuery()!=null || url.getFragment()!=null ||
           !url.getPath().matches("/?")) return false;
        if("https".equals(url.getScheme())) return true;
        return "http".equals(url.getScheme()) &&
            host.matches("(10[.][0-9]{1,3}|192[.]168|172[.](1[6-9]|2[0-9]|3[01]))[.][0-9]{1,3}[.][0-9]{1,3}");
    }
    protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if(request==1 && result==RESULT_OK && data!=null && data.getData()!=null) {
            play(data.getData());
        }
    }
    private void play(Uri uri){
            VideoView player = new VideoView(this);
            MediaController controls = new MediaController(this);
            setContentView(player);
            player.setMediaController(controls);
            player.setVideoURI(uri);
            player.setOnCompletionListener(v -> setup());
            player.start();
    }
    private void open() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient(){
            public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
                Uri uri = request.getUrl();
                return !server.getScheme().equals(uri.getScheme()) || !server.getAuthority().equalsIgnoreCase(uri.getAuthority());
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            public void onShowCustomView(View view, CustomViewCallback cb){
                custom=view;callback=cb;
                addContentView(view,new ViewGroup.LayoutParams(-1,-1));
            }
            public void onHideCustomView(){hideVideo();}
        });
        web.setDownloadListener((url,agent,disposition,mime,size)->{
            Uri uri = Uri.parse(url);
            if(!server.getScheme().equals(uri.getScheme()) || !server.getAuthority().equalsIgnoreCase(uri.getAuthority())
                || !uri.getPath().matches("/media/[a-zA-Z0-9_-]+/video")) return;
            new AlertDialog.Builder(this).setTitle("Guardar una copia en Descargas").setMessage("Seguirá disponible al cerrar sesión.")
            .setNegativeButton("Cancelar",null).setPositiveButton("Descargar",(dialog,id)->{
                String cookie = CookieManager.getInstance().getCookie(url);
                if(cookie==null)return;
                // Use a dedicated request without automatic redirects or a persisted cookie in DownloadManager.
                new Thread(()->save(url,cookie,mime)).start();
            }).show();
        });
        setContentView(web);
        web.loadUrl(server.toString());
        web.requestFocus();
    }
    private void save(String url,String cookie,String mime) {
        java.net.HttpURLConnection conn=null;
        java.io.File file=null;
        try{
            conn=(java.net.HttpURLConnection)new java.net.URL(url).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("Cookie",cookie);
            if(conn.getResponseCode()!=200)throw new java.io.IOException();
            String ext=MimeTypeMap.getSingleton().getExtensionFromMimeType(conn.getContentType());
            java.io.File dir=getExternalFilesDir(android.os.Environment.DIRECTORY_MOVIES);
            if(dir==null)throw new java.io.IOException();
            file=java.io.File.createTempFile("Cineorbe-",".part",dir);
            try(java.io.InputStream in=conn.getInputStream();java.io.FileOutputStream out=new java.io.FileOutputStream(file)){
                byte[] buffer=new byte[65536];
                for(int n;(n=in.read(buffer))!=-1;)out.write(buffer,0,n);
            }
            if(conn.getContentLengthLong()>=0 && file.length()!=conn.getContentLengthLong())throw new java.io.IOException();
            if(!file.renameTo(new java.io.File(dir,file.getName().replace(".part",ext==null?".mp4":"."+ext))))throw new java.io.IOException();
            show("Descarga guardada");
        }catch(Exception ex){if(file!=null)file.delete();show("No se pudo guardar el vídeo");}
        finally{if(conn!=null)conn.disconnect();}
    }
    private void show(String message){runOnUiThread(()->Toast.makeText(this,message,Toast.LENGTH_LONG).show());}
    private void hideVideo(){
        if(custom==null)return;
        ((ViewGroup)custom.getParent()).removeView(custom);
        custom=null;callback.onCustomViewHidden();
    }
    public void onBackPressed(){
        if(custom!=null){hideVideo();return;}
        if(web!=null){
            web.evaluateJavascript("(()=>{if(document.querySelector('dialog[open],.player')){const dialog=document.querySelector('dialog[open]');if(dialog)dialog.close();else document.querySelector('.player > button')?.click();return true}return false})()",value->{if(!"true".equals(value))setup();});
        }else if(findViewById(android.R.id.content) instanceof ViewGroup && ((ViewGroup)findViewById(android.R.id.content)).getChildAt(0) instanceof VideoView)setup();
        else super.onBackPressed();
    }
}
