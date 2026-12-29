typedef unsigned int u32; typedef unsigned char u8; typedef unsigned long long u64;
#define EX(n) __attribute__((export_name(n)))
static u32 rol(u32 x,int n){return x<<n|x>>(32-n);}
static u32 be(const u8*p){return (u32)p[0]<<24|p[1]<<16|p[2]<<8|p[3];}
EX("sha1_block") void sha1_block(u32*h,const u8*p){u32 w[80],a=h[0],b=h[1],c=h[2],d=h[3],e=h[4];for(int i=0;i<16;i++)w[i]=be(p+4*i);for(int i=16;i<80;i++)w[i]=rol(w[i-3]^w[i-8]^w[i-14]^w[i-16],1);
for(int i=0;i<80;i++){u32 f,k;if(i<20){f=(b&c)|(~b&d);k=0x5a827999;}else if(i<40){f=b^c^d;k=0x6ed9eba1;}else if(i<60){f=(b&c)|(b&d)|(c&d);k=0x8f1bbcdc;}else{f=b^c^d;k=0xca62c1d6;}u32 t=rol(a,5)+f+e+k+w[i];e=d;d=c;c=rol(b,30);b=a;a=t;}h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;h[4]+=e;}
EX("sha1_init") void sha1_init(u32*h){h[0]=0x67452301;h[1]=0xefcdab89;h[2]=0x98badcfe;h[3]=0x10325476;h[4]=0xc3d2e1f0;}
EX("fnv") u32 fnv(const u8*p,int n){u32 h=0x811c9dc5;while(n--){h^=*p++;h*=0x01000193;}return h;}
EX("murmur") u32 murmur(const u8*key,int len,u32 seed){u32 h=seed,k;for(int i=len>>2;i;i--){k=*(u32*)key;key+=4;k*=0xcc9e2d51;k=rol(k,15);k*=0x1b873593;h^=k;h=rol(h,13);h=h*5+0xe6546b64;}k=0;for(int i=len&3;i;i--){k<<=8;k|=key[i-1];}k*=0xcc9e2d51;k=rol(k,15);k*=0x1b873593;h^=k;h^=len;h^=h>>16;h*=0x85ebca6b;h^=h>>13;h*=0xc2b2ae35;h^=h>>16;return h;}
EX("splitmix") u64 splitmix(u64*s){u64 z=(*s+=0x9e3779b97f4a7c15ull);z=(z^(z>>30))*0xbf58476d1ce4e5b9ull;z=(z^(z>>27))*0x94d049bb133111ebull;return z^(z>>31);}
EX("tea") void tea(u32*v,const u32*k){u32 a=v[0],b=v[1],s=0;for(int i=0;i<32;i++){s+=0x9e3779b9;a+=((b<<4)+k[0])^(b+s)^((b>>5)+k[1]);b+=((a<<4)+k[2])^(a+s)^((a>>5)+k[3]);}v[0]=a;v[1]=b;}
EX("crc32") u32 crc32(const u8*p,int n){u32 c=~0u;while(n--){c^=*p++;for(int k=0;k<8;k++)c=c&1?(c>>1)^0xedb88320:c>>1;}return ~c;}
EX("mix") u32 mulberry(u32*s){u32 t=*s+=0x6d2b79f5;t=(t^t>>15)*(t|1);t^=t+(t^t>>7)*(t|61);return t^t>>14;}
EX("nothing") u32 nothing(u32 x){return (x*37+12)^(x>>3);}
