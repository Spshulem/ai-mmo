#include "../runtime/native/AiMmoSoulPvp.h"
#include <cassert>
int main() {
    using namespace AiMmoSoulPvp;
    assert(Selected("1,2","3,4",1,0));
    assert(Selected("1,2","3,4",4,1));
    assert(!Selected("1,2","3,4",1,1));
    assert(!Selected("1,2","3,4",4,0));
    assert(!Selected("1","2",1,2));
    assert(!Selected("","",1,0));
    assert(!Selected("1","1",1,0));
    assert(!Selected("1,01","2",1,0));
    assert(!Selected("1,","2",1,0));
    assert(!Selected("1, 2","3",1,0));
    assert(!Selected("1,0","3",1,0));
    assert(!Selected("1,4294967296","3",1,0));
    assert(Selected("1,2,3,4,5,6,7,8,9,10","11",10,0));
    assert(!Selected("1,2,3,4,5,6,7,8,9,10,12","11",10,0));
    assert(!Selected("1","bad",1,0));
    assert(!Selected("1","-2",1,0));
}
