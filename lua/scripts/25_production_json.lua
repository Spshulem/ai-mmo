-- Strict, bounded ASCII JSON subset for internal production acknowledgements.
-- No chat text is decoded here. Reject unsupported values instead of guessing.
function AI_MMO.production_decode(raw)
    if type(raw)~='string' or #raw>16384 then return nil end
    local p,nodes=1,0
    local function ws()local _,last=raw:find('^[ \r\n\t]*',p);p=(last or p-1)+1 end
    local function str()
        assert(raw:sub(p,p)=='"');p=p+1;local out={}
        while p<=#raw do
            local c=raw:sub(p,p);p=p+1
            if c=='"' then return table.concat(out) end
            if c=='\\' then
                local e=raw:sub(p,p);p=p+1
                local escapes={['"']='"',['\\']='\\',['/']='/',b='\b',f='\f',n='\n',r='\r',t='\t'}
                c=escapes[e];assert(c)
            else assert(c:byte()>=32 and c:byte()<127) end
            out[#out+1]=c
        end
        error('unterminated')
    end
    local value
    value=function(depth)
        assert(depth<=12);nodes=nodes+1;assert(nodes<=1024);ws()
        local c=raw:sub(p,p)
        if c=='"' then return str() end
        if c=='{' or c=='[' then
            p=p+1;local result,seen={},{};local close=c=='{' and '}' or ']';ws()
            if raw:sub(p,p)==close then p=p+1;return result end
            local index=1
            while true do
                ws();local key=index
                if c=='{' then key=str();assert(not seen[key]);seen[key]=true;ws();assert(raw:sub(p,p)==':');p=p+1 end
                result[key]=value(depth+1);index=index+1;ws()
                local separator=raw:sub(p,p);p=p+1
                if separator==close then return result end
                assert(separator==',')
            end
        end
        for token,v in pairs({['true']=true,['false']=false}) do
            if raw:sub(p,p+#token-1)==token then p=p+#token;return v end
        end
        local digits=raw:match('^%d+',p);assert(digits and (#digits==1 or digits:sub(1,1)~='0'))
        p=p+#digits;local number=tonumber(digits);assert(number and number<=9007199254740991)
        return number
    end
    local ok,result=pcall(function()local v=value(0);ws();assert(p>#raw);return v end)
    if ok then return result end
end

function AI_MMO.production_equal(a,b)
    if type(a)~=type(b) then return false end
    if type(a)~='table' then return a==b end
    for k,v in pairs(a) do if not AI_MMO.production_equal(v,b[k]) then return false end end
    for k in pairs(b) do if a[k]==nil then return false end end
    return true
end
